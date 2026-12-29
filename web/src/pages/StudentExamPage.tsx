import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  RotateCcw,
  Maximize2,
  AlertTriangle,
  Check,
  X,
  FlaskConical,
  ChevronLeft,
  ChevronRight,
  Send,
  Clock,
  LogOut,
  Lightbulb,
} from 'lucide-react';
import { apiFetch, wsUrl } from '../api';
import { CodeEditor } from '../components/CodeEditor';
import { Modal } from '../components/Modal';

interface ExerciseItem {
  id: number;
  title: string;
  prompt_md: string;
  class_name: string;
  starter_code: string;
  points: number;
  time_limit_ms: number;
  visibleTestNames?: string[];
  saved_code: string | null;
  submitted: number | null;
  passed_tests: number | null;
  total_tests: number | null;
  score: number | null;
}

interface RunOutcome {
  compiled: boolean;
  timedOut: boolean;
  compilerOutput: string;
  runtimeOutput: string;
  passedTests: number;
  totalTests: number;
  tests: Array<{ name: string; passed: boolean; message?: string }>;
  durationMs: number;
}

interface FinishResult {
  ok: boolean;
  totalScore: number;
  totalMaxPoints: number;
  summary: Array<{
    exerciseId: number;
    title: string;
    compiled: boolean;
    passedTests: number;
    totalTests: number;
    score: number;
    maxPoints: number;
  }>;
}

interface StudentExamPageProps {
  token: string;
  student: { id: number; email: string; cedula: string; fullName: string };
  exam: { id: number; title: string; duration_minutes?: number; ends_at?: string | null };
  onLogout: (message?: string) => void;
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

function parseSqlUtcMs(sqlDate: string | null | undefined): number | null {
  if (!sqlDate) return null;
  const iso = sqlDate.includes('T') ? sqlDate : `${sqlDate.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

export function StudentExamPage({ token, student, exam, onLogout }: StudentExamPageProps) {
  const [exercises, setExercises] = useState<ExerciseItem[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [codes, setCodes] = useState<Record<number, string>>({});
  const [resultsByEx, setResultsByEx] = useState<Record<number, RunOutcome>>({});
  const [running, setRunning] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [warningMsg, setWarningMsg] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(Boolean(document.fullscreenElement));
  const [error, setError] = useState('');
  const [hintDismissed, setHintDismissed] = useState<Record<number, boolean>>({});

  // In-app modals (no browser alert/confirm)
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [finishModalOpen, setFinishModalOpen] = useState(false);
  const [finishResult, setFinishResult] = useState<FinishResult | null>(null);
  const [remainingSec, setRemainingSec] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const autoSubmittedRef = useRef(false);

  const sendEvent = useCallback((type: string, detail?: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type, detail }));
    }
  }, []);

  // Load exam exercises & timer
  useEffect(() => {
    apiFetch<{ exam: { ends_at?: string | null; duration_minutes?: number }; exercises: ExerciseItem[] }>(
      '/api/student/exam',
      {},
      token
    )
      .then((data) => {
        setExercises(data.exercises);
        const initialCodes: Record<number, string> = {};
        data.exercises.forEach((ex) => {
          initialCodes[ex.id] = ex.saved_code ?? ex.starter_code;
        });
        setCodes(initialCodes);

        const endMs = parseSqlUtcMs(data.exam?.ends_at);
        if (endMs) {
          setRemainingSec(Math.max(0, Math.floor((endMs - Date.now()) / 1000)));
        } else if (data.exam?.duration_minutes) {
          setRemainingSec(data.exam.duration_minutes * 60);
        }
      })
      .catch((err) => setError((err as Error).message));
  }, [token]);

  // Countdown timer
  useEffect(() => {
    if (remainingSec === null || finishResult) return;
    if (remainingSec <= 0) {
      if (!autoSubmittedRef.current) {
        autoSubmittedRef.current = true;
        handleFinishExam();
      }
      return;
    }
    const id = setInterval(() => {
      setRemainingSec((prev) => (prev === null ? null : Math.max(0, prev - 1)));
    }, 1000);
    return () => clearInterval(id);
  });

  // WebSocket connection + heartbeat
  useEffect(() => {
    const ws = new WebSocket(wsUrl(`/ws/student?token=${encodeURIComponent(token)}`));
    wsRef.current = ws;

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'FORCE_LOGOUT') {
          onLogout(msg.reason || 'Tu sesión fue reiniciada por el docente.');
        }
      } catch {
        // ignore
      }
    };

    const hb = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'HEARTBEAT' }));
      }
    }, 10000);

    return () => {
      clearInterval(hb);
      ws.close();
    };
  }, [token, onLogout]);

  // Anti-cheat listeners
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        sendEvent('LEAVE_TAB', 'Cambió de pestaña o minimizó el navegador');
        setWarningMsg('Se registró que saliste de la evaluación. El docente fue notificado.');
      } else {
        sendEvent('FOCUS_RESTORED');
      }
    };
    const onBlur = () => {
      sendEvent('BLUR', 'La ventana perdió el foco');
      setWarningMsg('Pérdida de foco detectada. Permanece dentro de la evaluación.');
    };
    const onFocus = () => sendEvent('FOCUS_RESTORED');
    const onFullscreen = () => {
      const fs = Boolean(document.fullscreenElement);
      setIsFullscreen(fs);
      if (!fs) {
        sendEvent('EXIT_FULLSCREEN', 'Salió de pantalla completa');
        setWarningMsg('Saliste de pantalla completa. El docente fue notificado.');
      }
    };
    const blockClipboard = (e: ClipboardEvent) => {
      e.preventDefault();
      const map: Record<string, string> = {
        copy: 'COPY_BLOCKED',
        cut: 'CUT_BLOCKED',
        paste: 'PASTE_BLOCKED',
      };
      sendEvent(map[e.type] || 'COPY_BLOCKED', `Intento bloqueado: ${e.type}`);
      setWarningMsg('Copiar, cortar y pegar están deshabilitados durante la evaluación.');
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && ['c', 'v', 'x'].includes(key)) {
        e.preventDefault();
        sendEvent(
          key === 'v' ? 'PASTE_BLOCKED' : key === 'x' ? 'CUT_BLOCKED' : 'COPY_BLOCKED',
          `Atajo bloqueado: Ctrl+${key.toUpperCase()}`
        );
        setWarningMsg('Atajos de copiar, cortar y pegar están bloqueados.');
      }
      if (e.key === 'F12' || (e.ctrlKey && e.shiftKey && ['i', 'j', 'c'].includes(key))) {
        e.preventDefault();
      }
    };
    const onContextMenu = (e: MouseEvent) => e.preventDefault();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('copy', blockClipboard);
    document.addEventListener('cut', blockClipboard);
    document.addEventListener('paste', blockClipboard);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('contextmenu', onContextMenu);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('copy', blockClipboard);
      document.removeEventListener('cut', blockClipboard);
      document.removeEventListener('paste', blockClipboard);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('contextmenu', onContextMenu);
    };
  }, [sendEvent]);

  const selected = exercises[currentIdx] ?? null;
  const currentCode = selected ? (codes[selected.id] ?? '') : '';
  const currentResult = selected ? resultsByEx[selected.id] ?? null : null;

  // Autosave
  useEffect(() => {
    if (!selected || finishResult) return;
    setSaveState('saving');
    const t = setTimeout(() => {
      apiFetch(
        '/api/student/save',
        { method: 'POST', body: JSON.stringify({ exerciseId: selected.id, code: currentCode }) },
        token
      )
        .then(() => setSaveState('saved'))
        .catch(() => setSaveState('idle'));
    }, 900);
    return () => clearTimeout(t);
  }, [currentCode, selected, token, finishResult]);

  const enterFullscreen = () => {
    document.documentElement.requestFullscreen?.().catch(() => {});
  };

  const handleRun = async () => {
    if (!selected || finishing) return;
    setRunning(true);
    setError('');
    setHintDismissed((prev) => ({ ...prev, [selected.id]: false }));
    try {
      const outcome = await apiFetch<RunOutcome>(
        '/api/student/run',
        { method: 'POST', body: JSON.stringify({ exerciseId: selected.id, code: currentCode }) },
        token
      );
      setResultsByEx((prev) => ({ ...prev, [selected.id]: outcome }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const handleResetConfirm = () => {
    if (!selected) return;
    setCodes((prev) => ({ ...prev, [selected.id]: selected.starter_code }));
    setResultsByEx((prev) => {
      const next = { ...prev };
      delete next[selected.id];
      return next;
    });
    setResetModalOpen(false);
  };

  const handleFinishExam = async () => {
    setFinishModalOpen(false);
    setFinishing(true);
    setError('');
    try {
      const res = await apiFetch<FinishResult>(
        '/api/student/finish',
        { method: 'POST', body: JSON.stringify({ codes }) },
        token
      );
      setFinishResult(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setFinishing(false);
    }
  };

  // Build test list rows for left panel (shows neutral flask before running, check/X after)
  const testItems: Array<{ label: string; status: 'idle' | 'pass' | 'fail'; message?: string }> = [];
  if (selected) {
    const expected = selected.visibleTestNames || [];
    if (currentResult && currentResult.compiled && currentResult.tests.length > 0) {
      currentResult.tests.forEach((t, idx) => {
        testItems.push({
          label: t.name || expected[idx] || `Prueba ${idx + 1}`,
          status: t.passed ? 'pass' : 'fail',
          message: t.message,
        });
      });
    } else if (expected.length > 0) {
      const allPassedFallback =
        Boolean(currentResult && currentResult.compiled && !currentResult.timedOut && currentResult.totalTests > 0 && currentResult.passedTests === currentResult.totalTests);
      const hasFailedRun =
        Boolean(currentResult && (!currentResult.compiled || currentResult.timedOut || currentResult.passedTests < currentResult.totalTests));
      expected.forEach((name) => {
        testItems.push({
          label: name,
          status: allPassedFallback ? 'pass' : hasFailedRun ? 'fail' : 'idle',
        });
      });
    }
  }

  const firstFailedTest = currentResult?.compiled
    ? currentResult.tests.find((t) => !t.passed)
    : undefined;

  const timerClass =
    remainingSec !== null && remainingSec <= 60
      ? 'timer-pill timer-pill-danger'
      : remainingSec !== null && remainingSec <= 300
        ? 'timer-pill timer-pill-warn'
        : 'timer-pill';

  return (
    <div className="exam-screen">
      {!isFullscreen && !finishResult && (
        <div className="fullscreen-overlay">
          <div className="card" style={{ maxWidth: '460px', textAlign: 'center' }}>
            <AlertTriangle size={40} color="#f59e0b" style={{ marginBottom: '0.75rem' }} />
            <h2 style={{ margin: '0 0 0.5rem' }}>Modo pantalla completa requerido</h2>
            <p style={{ color: 'var(--muted)', marginBottom: '1.25rem' }}>
              Para presentar la evaluación debes permanecer en pantalla completa. Salir de la pestaña o copiar/pegar queda registrado para el docente.
            </p>
            <button className="btn btn-primary" onClick={enterFullscreen} style={{ justifyContent: 'center', width: '100%' }}>
              <Maximize2 size={16} /> Entrar en pantalla completa
            </button>
          </div>
        </div>
      )}

      {/* Topbar */}
      <header className="topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <strong>{exam.title}</strong>
          <span className="badge badge-blue">{student.fullName || student.email}</span>
          {exercises.length > 0 && (
            <span className="badge badge-gray">
              Pregunta {currentIdx + 1} de {exercises.length}
            </span>
          )}
          <span style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>
            {saveState === 'saving' ? 'Guardando...' : saveState === 'saved' ? 'Guardado' : ''}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          {remainingSec !== null && (
            <span className={timerClass}>
              <Clock size={14} /> {formatTimer(remainingSec)}
            </span>
          )}
          <button
            className="btn btn-sm"
            disabled={currentIdx <= 0 || finishing}
            onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
          >
            <ChevronLeft size={14} /> Anterior
          </button>
          {currentIdx < exercises.length - 1 ? (
            <button
              className="btn btn-primary btn-sm"
              disabled={finishing}
              onClick={() => setCurrentIdx((i) => Math.min(exercises.length - 1, i + 1))}
            >
              Siguiente <ChevronRight size={14} />
            </button>
          ) : (
            <button
              className="btn btn-success btn-sm"
              disabled={finishing || exercises.length === 0 || Boolean(finishResult)}
              onClick={() => setFinishModalOpen(true)}
            >
              <Send size={14} /> {finishing ? 'Enviando...' : 'Finalizar y enviar'}
            </button>
          )}
          <button className="btn btn-sm" onClick={() => onLogout()}>
            <LogOut size={14} />
          </button>
        </div>
      </header>

      {warningMsg && (
        <div className="alert alert-warn" style={{ margin: '0.4rem 1rem 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{warningMsg}</span>
          <button className="btn btn-sm" onClick={() => setWarningMsg('')}>Entendido</button>
        </div>
      )}
      {error && (
        <div className="alert alert-error" style={{ margin: '0.4rem 1rem 0' }}>{error}</div>
      )}

      {/* 3-column layout */}
      <div className="exam-layout-3">
        {/* LEFT: Instructions + Tests checklist */}
        <aside className="exam-left-panel no-select">
          {selected ? (
            <>
              <div>
                <h2 style={{ margin: '0 0 0.25rem', fontSize: '1.15rem' }}>{selected.title}</h2>
                <div style={{ fontSize: '0.8rem', color: 'var(--muted)', marginBottom: '0.75rem' }}>
                  Clase: <code>{selected.class_name}.java</code> · {selected.points} pts
                </div>
                <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '0.88rem', lineHeight: 1.55, margin: 0 }}>
                  {selected.prompt_md}
                </pre>
              </div>

              <div>
                <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: '0.55rem' }}>
                  Pruebas:
                </div>
                {testItems.length === 0 ? (
                  <div style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>
                    Este ejercicio no tiene pruebas visibles configuradas.
                  </div>
                ) : (
                  <div className="test-list">
                    {testItems.map((t, idx) => (
                      <div key={idx} className="test-item">
                        <span
                          className={`test-icon ${
                            t.status === 'pass'
                              ? 'test-icon-pass'
                              : t.status === 'fail'
                                ? 'test-icon-fail'
                                : 'test-icon-idle'
                          }`}
                        >
                          {t.status === 'pass' ? (
                            <Check size={14} strokeWidth={3} />
                          ) : t.status === 'fail' ? (
                            <X size={14} strokeWidth={3} />
                          ) : (
                            <FlaskConical size={13} />
                          )}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 500 }}>
                            {idx + 1}. {t.label}
                          </div>
                          {t.status === 'fail' && t.message && (
                            <div style={{ color: '#fca5a5', fontSize: '0.78rem', marginTop: '0.2rem' }}>
                              {t.message}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div style={{ color: 'var(--muted)' }}>No hay ejercicios asignados a esta evaluación.</div>
          )}
        </aside>

        {/* CENTER: CodeMirror Editor + Footer */}
        <section className="exam-center-panel">
          <div className="exam-editor-wrap">
            {selected && (
              <CodeEditor
                value={currentCode}
                readOnly={Boolean(finishResult)}
                onChange={(val) => setCodes((prev) => ({ ...prev, [selected.id]: val }))}
                onBlockedAction={(type) => {
                  sendEvent(type, `Acción bloqueada en el editor: ${type}`);
                  setWarningMsg('Copiar, cortar, pegar y arrastrar están bloqueados en el editor.');
                }}
              />
            )}
          </div>

          {selected && currentResult && !hintDismissed[selected.id] && (!currentResult.compiled || firstFailedTest) && (
            <div className="exam-hint-bar">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}>
                <Lightbulb size={15} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {!currentResult.compiled
                    ? 'Error de compilación. Revisa la consola de la derecha.'
                    : `Prueba pendiente: ${firstFailedTest?.name}${firstFailedTest?.message ? ` — ${firstFailedTest.message}` : ''}`}
                </span>
              </div>
              <button
                className="btn btn-sm"
                style={{ padding: '0.15rem 0.4rem' }}
                onClick={() => setHintDismissed((prev) => ({ ...prev, [selected.id]: true }))}
              >
                <X size={13} />
              </button>
            </div>
          )}

          <div className="exam-editor-footer">
            <button
              className="btn btn-warning"
              disabled={running || finishing || !selected || Boolean(finishResult)}
              onClick={handleRun}
            >
              {running ? <span className="spinner" /> : <Play size={15} />}
              {running ? 'Compilando y ejecutando...' : 'Verificar tu código'}
            </button>
            <button
              className="btn"
              title="Restablecer código inicial"
              disabled={running || finishing || !selected || Boolean(finishResult)}
              onClick={() => setResetModalOpen(true)}
            >
              <RotateCcw size={15} /> Restablecer código
            </button>
          </div>
        </section>

        {/* RIGHT: Console (compilation errors & stdout) */}
        <aside className="exam-right-panel">
          <div className="exam-right-header">
            <span>Consola</span>
            {currentResult && <span>{currentResult.durationMs} ms</span>}
          </div>
          <div className="exam-right-body">
            {running && (
              <div style={{ color: '#99c9ff', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span className="spinner" />
                <span>// compilando y ejecutando pruebas...</span>
              </div>
            )}
            {!running && !currentResult && (
              <div style={{ color: 'var(--muted)' }}>
                {`/**\n * La salida de compilación, impresiones\n * en pantalla y pruebas aparecerá aquí.\n */`}
              </div>
            )}
            {!running && currentResult && (
              <>
                {!currentResult.compiled ? (
                  <div style={{ color: '#fca5a5' }}>
                    <strong>Error de compilación:</strong>
                    <pre style={{ whiteSpace: 'pre-wrap', margin: '0.45rem 0 0' }}>
                      {currentResult.compilerOutput}
                    </pre>
                  </div>
                ) : currentResult.timedOut ? (
                  <div style={{ color: '#fde68a' }}>{currentResult.runtimeOutput}</div>
                ) : (
                  <div>
                    <div
                      style={{
                        marginBottom: '0.6rem',
                        color:
                          currentResult.passedTests === currentResult.totalTests &&
                          currentResult.totalTests > 0
                            ? '#86efac'
                            : '#fde68a',
                      }}
                    >
                      // ejecutando pruebas: {currentResult.passedTests} / {currentResult.totalTests} correctas
                    </div>
                    <pre style={{ whiteSpace: 'pre-wrap', margin: 0, color: '#cbd5e1' }}>
                      {currentResult.runtimeOutput}
                    </pre>
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
      </div>

      {/* Modal: Reset Code */}
      <Modal
        open={resetModalOpen}
        title="Restablecer código"
        onClose={() => setResetModalOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setResetModalOpen(false)}>Cancelar</button>
            <button className="btn btn-danger" onClick={handleResetConfirm}>Sí, restablecer</button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          ¿Seguro que deseas restaurar el código inicial de <strong>{selected?.title}</strong>? Se perderán los cambios escritos en esta pregunta.
        </p>
      </Modal>

      {/* Modal: Finish Exam Confirmation */}
      <Modal
        open={finishModalOpen}
        title="Revisar y enviar evaluación"
        onClose={() => setFinishModalOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setFinishModalOpen(false)}>Volver a revisar</button>
            <button className="btn btn-success" onClick={handleFinishExam}>
              Finalizar y enviar evaluación
            </button>
          </>
        }
      >
        <p style={{ margin: '0 0 0.75rem', color: 'var(--muted)' }}>
          Se ejecutarán todas las pruebas unitarias (visibles y ocultas) para cada pregunta:
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          {exercises.map((ex, i) => {
            const changed = (codes[ex.id] ?? ex.starter_code).trim() !== ex.starter_code.trim();
            return (
              <div
                key={ex.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '0.45rem 0.65rem',
                  background: '#0b1220',
                  borderRadius: '6px',
                  border: '1px solid var(--border)',
                }}
              >
                <span>{i + 1}. {ex.title}</span>
                <span className={`badge ${changed ? 'badge-blue' : 'badge-yellow'}`}>
                  {changed ? 'Con código' : 'Sin cambios'}
                </span>
              </div>
            );
          })}
        </div>
      </Modal>

      {/* Modal: Exam Finished Summary */}
      <Modal
        open={Boolean(finishResult)}
        title="Evaluación enviada"
        footer={
          <button className="btn btn-primary" onClick={() => onLogout('Evaluación enviada correctamente.')}>
            Salir
          </button>
        }
      >
        {finishResult && (
          <div>
            <div className="alert alert-success">
              Puntaje total: <strong>{finishResult.totalScore.toFixed(2)} / {finishResult.totalMaxPoints.toFixed(2)} pts</strong>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              {finishResult.summary.map((s) => (
                <div
                  key={s.exerciseId}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    padding: '0.45rem 0.65rem',
                    background: '#0b1220',
                    borderRadius: '6px',
                    border: '1px solid var(--border)',
                  }}
                >
                  <span>{s.title}</span>
                  <span>
                    {s.passedTests}/{s.totalTests} pruebas · <strong>{s.score.toFixed(2)}/{s.maxPoints}</strong>
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>

      {/* Modal: Finishing / Evaluating */}
      <Modal open={finishing} title="Enviando evaluación">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', padding: '0.5rem 0' }}>
          <span className="spinner spinner-lg" style={{ color: '#feac32' }} />
          <div>
            <div style={{ fontWeight: 700, marginBottom: '0.2rem' }}>
              Evaluando tus respuestas...
            </div>
            <div style={{ color: 'var(--muted)', fontSize: '0.86rem' }}>
              Se están compilando y ejecutando todas las pruebas unitarias. Por favor no cierres esta ventana.
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
