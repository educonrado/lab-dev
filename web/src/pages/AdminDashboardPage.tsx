import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Activity, Users, BookOpen, PlayCircle, StopCircle, Unlock, Upload, Download, Trash2, Plus, LogOut } from 'lucide-react';
import { apiFetch, wsUrl } from '../api';

interface AdminDashboardPageProps {
  token: string;
  username: string;
  onLogout: () => void;
}

type Tab = 'monitor' | 'students' | 'exercises' | 'exams';

export function AdminDashboardPage({ token, username, onLogout }: AdminDashboardPageProps) {
  const [tab, setTab] = useState<Tab>('monitor');
  const [exams, setExams] = useState<any[]>([]);
  const [activeExamId, setActiveExamId] = useState<number | null>(null);
  const [monitor, setMonitor] = useState<{ students: any[]; events: any[]; stats?: any }>({ students: [], events: [] });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [students, setStudents] = useState<any[]>([]);
  const [exercises, setExercises] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // New exam form
  const [newExamTitle, setNewExamTitle] = useState('');
  const [newExamDuration, setNewExamDuration] = useState(60);

  // Test draft state (teacher can test unit tests while creating an exercise)
  const [testSolutionCode, setTestSolutionCode] = useState('');
  const [testingDraft, setTestingDraft] = useState(false);
  const [draftTestResult, setDraftTestResult] = useState<any | null>(null);

  const emptyExForm = {
    title: '',
    class_name: '',
    points: 10,
    time_limit_ms: 5000,
    prompt_md: '',
    starter_code: '',
    visible_tests_java: '',
    hidden_tests_java: '',
  };

  // Exercise form
  const [editingExId, setEditingExId] = useState<number | null>(null);
  const [exForm, setExForm] = useState(emptyExForm);

  const resetExForm = () => {
    setEditingExId(null);
    setExForm(emptyExForm);
    setTestSolutionCode('');
    setDraftTestResult(null);
  };

  const applyMethodTemplate = () => {
    setExForm({
      title: 'Suma de dos números',
      class_name: 'Calculadora',
      points: 10,
      time_limit_ms: 5000,
      prompt_md: 'Implementa `public static int sumar(int a, int b)`.\n\nEjemplo:\n- sumar(2, 3) -> 5',
      starter_code: `public class Calculadora {\n    public static int sumar(int a, int b) {\n        return 0;\n    }\n}\n`,
      visible_tests_java: `import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\npublic class CalculadoraVisibleTest {\n    @Test\n    void sumaBasica() {\n        assertEquals(5, Calculadora.sumar(2, 3));\n    }\n}\n`,
      hidden_tests_java: `import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\npublic class CalculadoraHiddenTest {\n    @Test\n    void sumaNegativos() {\n        assertEquals(-10, Calculadora.sumar(-4, -6));\n    }\n}\n`,
    });
    setDraftTestResult(null);
  };

  const applyConsoleTemplate = () => {
    setExForm({
      title: 'Saludo en consola',
      class_name: 'Saludo',
      points: 10,
      time_limit_ms: 5000,
      prompt_md: 'Imprime exactamente `Hola Mundo` en consola.\n\nSalida esperada:\nHola Mundo',
      starter_code: `public class Saludo {\n    public static void main(String[] args) {\n        // Escribe tu código aquí\n    }\n}\n`,
      visible_tests_java: `import org.junit.jupiter.api.Test;\nimport java.io.ByteArrayOutputStream;\nimport java.io.PrintStream;\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\npublic class SaludoVisibleTest {\n    @Test\n    void imprimeHolaMundo() {\n        PrintStream orig = System.out;\n        ByteArrayOutputStream out = new ByteArrayOutputStream();\n        System.setOut(new PrintStream(out));\n        try {\n            Saludo.main(new String[]{});\n        } finally {\n            System.setOut(orig);\n        }\n        assertEquals("Hola Mundo", out.toString().trim());\n    }\n}\n`,
      hidden_tests_java: '',
    });
    setDraftTestResult(null);
  };

  const loadExams = useCallback(async () => {
    const list = await apiFetch<any[]>('/api/admin/exams', {}, token);
    setExams(list);
    if (list.length > 0 && activeExamId === null) {
      const open = list.find((e) => e.status === 'OPEN') || list[0];
      setActiveExamId(open.id);
    }
  }, [token, activeExamId]);

  const loadMonitor = useCallback(async (examId: number) => {
    const snap = await apiFetch<{ students: any[]; events: any[] }>(`/api/admin/exams/${examId}/monitor`, {}, token);
    setMonitor(snap);
  }, [token]);

  const loadStudents = useCallback(async () => {
    setStudents(await apiFetch<any[]>('/api/admin/students', {}, token));
  }, [token]);

  const loadExercises = useCallback(async () => {
    setExercises(await apiFetch<any[]>('/api/admin/exercises', {}, token));
  }, [token]);

  useEffect(() => {
    loadExams();
    loadStudents();
    loadExercises();
  }, [loadExams, loadStudents, loadExercises]);

  useEffect(() => {
    if (activeExamId) {
      loadMonitor(activeExamId);
    }
  }, [activeExamId, loadMonitor]);

  // Real-time WebSocket updates for teacher
  useEffect(() => {
    const ws = new WebSocket(wsUrl(`/ws/admin?token=${encodeURIComponent(token)}`));
    ws.onmessage = (evt) => {
      try {
        const data = JSON.parse(evt.data);
        if ((data.type === 'MONITOR_UPDATE' || data.type === 'ALERT') && activeExamId) {
          loadMonitor(activeExamId);
        }
        if (data.type === 'EXAM_STATUS') {
          loadExams();
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, [token, activeExamId, loadMonitor, loadExams]);

  const activeExam = exams.find((e) => e.id === activeExamId) || null;

  const setExamStatus = async (examId: number, status: 'CLOSED' | 'OPEN' | 'FINISHED') => {
    setErr('');
    setMsg('');
    try {
      await apiFetch(`/api/admin/exams/${examId}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }, token);
      await loadExams();
      setMsg(status === 'OPEN' ? 'Ingreso habilitado para estudiantes.' : `Estado actualizado a ${status}.`);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const unlockStudent = async (studentId: number) => {
    if (!activeExamId) return;
    await apiFetch(`/api/admin/exams/${activeExamId}/students/${studentId}/unlock`, { method: 'POST' }, token);
    setMsg('Estudiante desbloqueado. Ya puede volver a ingresar.');
    loadMonitor(activeExamId);
  };

  const importCsv = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErr('');
    setMsg('');
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await apiFetch<{ imported: number; errors: Array<{ row: number; reason: string }> }>(
        '/api/admin/students/import',
        { method: 'POST', body: fd },
        token
      );
      setMsg(`Importados/actualizados: ${res.imported} estudiantes.${res.errors.length ? ` Errores: ${res.errors.length}` : ''}`);
      loadStudents();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      e.target.value = '';
    }
  };

  const saveExercise = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      if (editingExId) {
        await apiFetch(`/api/admin/exercises/${editingExId}`, { method: 'PUT', body: JSON.stringify(exForm) }, token);
        setMsg('Ejercicio actualizado.');
      } else {
        await apiFetch('/api/admin/exercises', { method: 'POST', body: JSON.stringify(exForm) }, token);
        setMsg('Ejercicio creado.');
      }
      setEditingExId(null);
      loadExercises();
    } catch (error) {
      setErr((error as Error).message);
    }
  };

  const toggleExerciseInExam = async (exam: any, exerciseId: number) => {
    const current: number[] = exam.exerciseIds || [];
    const next = current.includes(exerciseId)
      ? current.filter((id) => id !== exerciseId)
      : [...current, exerciseId];
    await apiFetch(`/api/admin/exams/${exam.id}/exercises`, { method: 'PUT', body: JSON.stringify({ exerciseIds: next }) }, token);
    loadExams();
  };

  const createExam = async (e: FormEvent) => {
    e.preventDefault();
    if (!newExamTitle.trim()) return;
    const created = await apiFetch<any>(
      '/api/admin/exams',
      { method: 'POST', body: JSON.stringify({ title: newExamTitle, duration_minutes: newExamDuration, exerciseIds: [] }) },
      token
    );
    setNewExamTitle('');
    await loadExams();
    setActiveExamId(created.id);
    setMsg('Evaluación creada.');
  };

  const updateExamDuration = async (examId: number, duration_minutes: number) => {
    await apiFetch(`/api/admin/exams/${examId}/duration`, { method: 'PUT', body: JSON.stringify({ duration_minutes }) }, token);
    loadExams();
    setMsg(`Duración actualizada a ${duration_minutes} minutos.`);
  };

  const runDraftTests = async () => {
    setErr('');
    setTestingDraft(true);
    setDraftTestResult(null);
    try {
      const code = testSolutionCode.trim() || exForm.starter_code;
      const res = await apiFetch<any>(
        '/api/admin/exercises/test-draft',
        {
          method: 'POST',
          body: JSON.stringify({
            class_name: exForm.class_name,
            code,
            visible_tests_java: exForm.visible_tests_java,
            hidden_tests_java: exForm.hidden_tests_java,
            time_limit_ms: exForm.time_limit_ms,
          }),
        },
        token
      );
      setDraftTestResult(res);
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setTestingDraft(false);
    }
  };

  const exportCsv = async () => {
    if (!activeExamId) return;
    const res = await fetch(`/api/admin/exams/${activeExamId}/export`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `resultados-examen-${activeExamId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const openExam = exams.find((e) => e.status === 'OPEN') || null;
  const openExamRemainingSec = (() => {
    if (!openExam?.ends_at) return null;
    const iso = String(openExam.ends_at).includes('T')
      ? openExam.ends_at
      : `${String(openExam.ends_at).replace(' ', 'T')}Z`;
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return null;
    return Math.max(0, Math.floor((ms - nowMs) / 1000));
  })();

  const openExamRemaining = (() => {
    if (openExamRemainingSec === null) return null;
    const h = Math.floor(openExamRemainingSec / 3600);
    const m = Math.floor((openExamRemainingSec % 3600) / 60);
    const s = openExamRemainingSec % 60;
    const p = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${p(h)}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
  })();

  useEffect(() => {
    if (openExam && openExamRemainingSec === 0) {
      loadExams();
      if (activeExamId) loadMonitor(activeExamId);
    }
  }, [openExam, openExamRemainingSec, activeExamId, loadExams, loadMonitor]);

  const sortedMonitorStudents = [...monitor.students].sort((a, b) => {
    if (b.infractionCount !== a.infractionCount) return b.infractionCount - a.infractionCount;
    if (Number(b.away) !== Number(a.away)) return Number(b.away) - Number(a.away);
    if (Number(a.connected) !== Number(b.connected)) return Number(a.connected) - Number(b.connected);
    return String(a.fullName || a.email).localeCompare(String(b.fullName || b.email));
  });

  const stats = monitor.stats;

  const updateExamSettings = async (
    examId: number,
    settings: { shuffle_questions?: boolean; questions_per_student?: number }
  ) => {
    await apiFetch(`/api/admin/exams/${examId}/settings`, { method: 'PUT', body: JSON.stringify(settings) }, token);
    loadExams();
    setMsg('Configuración de la evaluación actualizada.');
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <header className="topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <strong style={{ fontSize: '1.05rem', color: '#ffffff' }}>Lab-Dev</strong>
          {openExam && (
            <span className={`badge ${openExamRemainingSec !== null && openExamRemainingSec <= 60 ? 'badge-red' : 'badge-green'}`}>
              Evaluación activa: {openExam.title}
              {openExamRemaining ? ` · ${openExamRemaining}` : ''}
            </span>
          )}
          {!openExam && activeExam?.status === 'FINISHED' && (
            <span className="badge badge-gray">
              Evaluación finalizada: {activeExam.title}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span className="badge badge-blue">Perfil: {username}</span>
          <button className="btn btn-sm" onClick={onLogout}>
            <LogOut size={14} /> Salir
          </button>
        </div>
      </header>

      <nav style={{ display: 'flex', gap: '0.5rem', padding: '0.75rem 1.25rem', borderBottom: '1px solid var(--border)', background: 'var(--surface)' }}>
        <button className={`btn btn-sm ${tab === 'monitor' ? 'btn-primary' : ''}`} onClick={() => setTab('monitor')}>
          <Activity size={14} /> Monitor en vivo
        </button>
        <button className={`btn btn-sm ${tab === 'students' ? 'btn-primary' : ''}`} onClick={() => setTab('students')}>
          <Users size={14} /> Estudiantes ({students.length})
        </button>
        <button className={`btn btn-sm ${tab === 'exercises' ? 'btn-primary' : ''}`} onClick={() => setTab('exercises')}>
          <BookOpen size={14} /> Ejercicios ({exercises.length})
        </button>
        <button className={`btn btn-sm ${tab === 'exams' ? 'btn-primary' : ''}`} onClick={() => setTab('exams')}>
          <PlayCircle size={14} /> Evaluaciones ({exams.length})
        </button>
      </nav>

      <main style={{ padding: '1.25rem', maxWidth: '1300px', width: '100%', margin: '0 auto' }}>
        {msg && <div className="alert alert-success">{msg}</div>}
        {err && <div className="alert alert-error">{err}</div>}
        {activeExam?.status === 'FINISHED' && (
          <div className="alert alert-warn">
            La evaluación <strong>{activeExam.title}</strong> ha <strong>FINALIZADO</strong>. Puedes revisar los resultados o exportarlos a CSV.
          </div>
        )}

        {tab === 'monitor' && (
          <>
            {stats && (
              <div className="kpi-grid">
                <div className="kpi-card kpi-card-green">
                  <div className="kpi-label">Enviados / Cargados</div>
                  <div className="kpi-value">{stats.finishedCount} / {stats.totalEnrolled}</div>
                  <div className="kpi-sub">Ingresaron: {stats.joinedCount}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Activos ahora</div>
                  <div className="kpi-value">{stats.activeNow}</div>
                  <div className="kpi-sub">En línea sin alertas</div>
                </div>
                <div className="kpi-card kpi-card-yellow">
                  <div className="kpi-label">% de aciertos</div>
                  <div className="kpi-value">{stats.accuracyPct}%</div>
                  <div className="kpi-sub">Pruebas aprobadas</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Promedio</div>
                  <div className="kpi-value">{Number(stats.averageScore).toFixed(2)}</div>
                  <div className="kpi-sub">Máx {Number(stats.maxScore).toFixed(1)} · Mín {Number(stats.minScore).toFixed(1)}</div>
                </div>
                <div className="kpi-card kpi-card-red">
                  <div className="kpi-label">Con observaciones</div>
                  <div className="kpi-value">{stats.withAlerts}</div>
                  <div className="kpi-sub">Estudiantes con alertas</div>
                </div>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr', gap: '1rem' }}>
              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h3 style={{ margin: 0 }}>Estudiantes en {activeExam?.title || 'la evaluación'}</h3>
                  <button className="btn btn-sm" onClick={exportCsv} disabled={!activeExamId}>
                    <Download size={14} /> Exportar CSV
                  </button>
                </div>
                {sortedMonitorStudents.length === 0 ? (
                  <div style={{ color: 'var(--muted)', padding: '1rem 0' }}>
                    Ningún estudiante ha ingresado todavía.
                  </div>
                ) : (
                  <div className="monitor-cards-grid">
                    {sortedMonitorStudents.map((s) => {
                      const cardClass = !s.connected
                        ? 'student-card student-card-offline'
                        : s.away
                          ? 'student-card student-card-away'
                          : 'student-card';
                      return (
                        <div key={s.studentId} className={cardClass}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.4rem' }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: '0.9rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {s.fullName || s.email}
                            </div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>{s.cedula}</div>
                          </div>
                          {!s.connected ? (
                            <span className="badge badge-yellow">Desc.</span>
                          ) : s.away ? (
                            <span className="badge badge-red">Alerta</span>
                          ) : (
                            <span className="badge badge-green">Activo</span>
                          )}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: 'var(--muted)' }}>
                          <span>Salidas: <strong style={{ color: s.infractionCount > 0 ? '#fca5a5' : 'var(--text)' }}>{s.infractionCount}</strong></span>
                          <span>Env.: <strong style={{ color: 'var(--text)' }}>{s.submittedCount}</strong></span>
                          <span>Pts: <strong style={{ color: 'var(--text)' }}>{Number(s.totalScore).toFixed(1)}</strong></span>
                        </div>
                        <button
                          className="btn btn-warning btn-sm"
                          style={{ justifyContent: 'center', marginTop: '0.2rem' }}
                          onClick={() => unlockStudent(s.studentId)}
                        >
                          <Unlock size={13} /> Desbloquear
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="card">
              <h3 style={{ margin: '0 0 0.75rem' }}>Registro de eventos en tiempo real</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '500px', overflowY: 'auto' }}>
                {monitor.events.length === 0 ? (
                  <div style={{ color: 'var(--muted)', fontSize: '0.88rem' }}>Sin eventos aún.</div>
                ) : (
                  monitor.events.map((ev) => (
                    <div key={ev.id} style={{ padding: '0.55rem 0.7rem', background: '#0b1220', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '0.84rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.2rem' }}>
                        <strong>{ev.fullName || ev.email}</strong>
                        <span className="badge badge-red">{ev.eventType}</span>
                      </div>
                      <div style={{ color: 'var(--muted)', fontSize: '0.78rem' }}>
                        {ev.metadata || ''} · {ev.createdAt}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
          </>
        )}

        {tab === 'students' && (
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
              <div>
                <h3 style={{ margin: 0 }}>Padrón de estudiantes (CSV)</h3>
                <p style={{ margin: '0.2rem 0 0', color: 'var(--muted)', fontSize: '0.85rem' }}>
                  Columnas esperadas: <code>correo,cedula,nombre</code> (nombre opcional).
                </p>
              </div>
              <label className="btn btn-primary">
                <Upload size={15} /> Importar CSV
                <input type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={importCsv} />
              </label>
            </div>
            <table className="table">
              <thead>
                <tr><th>Cédula</th><th>Correo</th><th>Nombre</th><th>Acción</th></tr>
              </thead>
              <tbody>
                {students.length === 0 ? (
                  <tr><td colSpan={4} style={{ color: 'var(--muted)' }}>No hay estudiantes catastrados.</td></tr>
                ) : (
                  students.map((s) => (
                    <tr key={s.id}>
                      <td>{s.cedula}</td>
                      <td>{s.email}</td>
                      <td>{s.fullName || '—'}</td>
                      <td>
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={async () => {
                            await apiFetch(`/api/admin/students/${s.id}`, { method: 'DELETE' }, token);
                            loadStudents();
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'exercises' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.3fr', gap: '1rem' }}>
            <div className="card">
              <h3 style={{ margin: '0 0 0.75rem' }}>Banco de ejercicios</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {exercises.map((ex) => (
                  <div key={ex.id} style={{ padding: '0.7rem', background: '#0b1220', border: '1px solid var(--border)', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <strong>{ex.title}</strong>
                      <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>{ex.class_name}.java · {ex.points} pts</div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.4rem' }}>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          setEditingExId(ex.id);
                          setExForm({
                            title: ex.title,
                            class_name: ex.class_name,
                            points: ex.points,
                            time_limit_ms: ex.time_limit_ms,
                            prompt_md: ex.prompt_md,
                            starter_code: ex.starter_code,
                            visible_tests_java: ex.visible_tests_java,
                            hidden_tests_java: ex.hidden_tests_java,
                          });
                        }}
                      >
                        Editar
                      </button>
                      <button
                        className="btn btn-danger btn-sm"
                        onClick={async () => {
                          await apiFetch(`/api/admin/exercises/${ex.id}`, { method: 'DELETE' }, token);
                          loadExercises();
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <form className="card" onSubmit={saveExercise} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <h3 style={{ margin: 0 }}>{editingExId ? `Editando ejercicio #${editingExId}` : 'Nuevo ejercicio Java 25'}</h3>
                  <span className={`badge ${editingExId ? 'badge-yellow' : 'badge-blue'}`}>
                    {editingExId ? 'MODO EDICIÓN' : 'CREANDO'}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-sm" onClick={applyMethodTemplate}>Plantilla: Método</button>
                  <button type="button" className="btn btn-sm" onClick={applyConsoleTemplate}>Plantilla: Consola</button>
                  <button type="button" className="btn btn-sm" onClick={resetExForm}>Limpiar / Nuevo</button>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 0.7fr', gap: '0.6rem' }}>
                <input className="input" placeholder="Título (ej. Suma de dos números)" required value={exForm.title} onChange={(e) => setExForm({ ...exForm, title: e.target.value })} />
                <input className="input" placeholder="ClaseJava (ej. Calculadora)" required value={exForm.class_name} onChange={(e) => setExForm({ ...exForm, class_name: e.target.value })} />
                <input className="input" type="number" step="0.5" min="1" placeholder="Puntos" value={exForm.points} onChange={(e) => setExForm({ ...exForm, points: Number(e.target.value) })} />
              </div>
              <textarea className="textarea" rows={4} placeholder="Enunciado con 1–2 ejemplos claros de entrada y salida esperada..." required value={exForm.prompt_md} onChange={(e) => setExForm({ ...exForm, prompt_md: e.target.value })} />
              <div>
                <label style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>Código inicial Java 25 (lo que verá el estudiante al iniciar)</label>
                <textarea className="textarea" rows={5} placeholder="public class Calculadora { ... }" required value={exForm.starter_code} onChange={(e) => setExForm({ ...exForm, starter_code: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>Pruebas JUnit 5 VISIBLES (se muestran y ejecutan al pulsar Verificar tu código)</label>
                <textarea className="textarea" rows={6} placeholder="Clase JUnit 5 pública con métodos @Test visibles..." value={exForm.visible_tests_java} onChange={(e) => setExForm({ ...exForm, visible_tests_java: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>Pruebas JUnit 5 OCULTAS (solo se ejecutan al pulsar Finalizar y enviar)</label>
                <textarea className="textarea" rows={5} placeholder="Clase JUnit 5 pública con casos borde ocultos (opcional)..." value={exForm.hidden_tests_java} onChange={(e) => setExForm({ ...exForm, hidden_tests_java: e.target.value })} />
              </div>

              <div style={{ padding: '0.8rem', background: '#0b1220', border: '1px solid var(--border)', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
                  Código de solución para probar (opcional; si queda vacío usa el código inicial)
                </label>
                <textarea
                  className="textarea"
                  rows={4}
                  placeholder="Pega aquí tu solución de referencia para comprobar que tus pruebas unitarias compilan y pasan..."
                  value={testSolutionCode}
                  onChange={(e) => setTestSolutionCode(e.target.value)}
                />
                <button type="button" className="btn btn-warning btn-sm" disabled={testingDraft} onClick={runDraftTests} style={{ alignSelf: 'flex-start' }}>
                  {testingDraft ? 'Probando...' : 'Probar pruebas unitarias'}
                </button>
                {draftTestResult && (
                  <div style={{ fontSize: '0.82rem', marginTop: '0.25rem' }}>
                    {!draftTestResult.compiled ? (
                      <pre style={{ color: '#fca5a5', whiteSpace: 'pre-wrap', margin: 0 }}>{draftTestResult.compilerOutput}</pre>
                    ) : draftTestResult.timedOut ? (
                      <div style={{ color: '#fde68a' }}>{draftTestResult.runtimeOutput}</div>
                    ) : (
                      <div>
                        <div style={{ color: draftTestResult.passedTests === draftTestResult.totalTests && draftTestResult.totalTests > 0 ? '#86efac' : '#fde68a', marginBottom: '0.25rem' }}>
                          Pruebas aprobadas: {draftTestResult.passedTests} / {draftTestResult.totalTests} ({draftTestResult.durationMs} ms)
                        </div>
                        {draftTestResult.tests?.map((t: any, i: number) => (
                          <div key={i} style={{ color: t.passed ? '#86efac' : '#fca5a5' }}>
                            {t.passed ? '✓' : '✗'} {t.name}{t.message ? ` — ${t.message}` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <button className="btn btn-primary" type="submit" style={{ justifyContent: 'center' }}>
                <Plus size={15} /> {editingExId ? 'Guardar cambios' : 'Crear ejercicio'}
              </button>
            </form>
          </div>
        )}

        {tab === 'exams' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <form className="card" onSubmit={createExam} style={{ display: 'flex', gap: '0.6rem', alignItems: 'center' }}>
              <input className="input" placeholder="Nombre de nueva evaluación (ej. Parcial 1 — Java 25)" value={newExamTitle} onChange={(e) => setNewExamTitle(e.target.value)} />
              <input
                className="input"
                type="number"
                min={5}
                max={360}
                title="Duración en minutos"
                style={{ width: '120px' }}
                value={newExamDuration}
                onChange={(e) => setNewExamDuration(Number(e.target.value))}
              />
              <span style={{ color: 'var(--muted)', fontSize: '0.84rem', whiteSpace: 'nowrap' }}>min</span>
              <button className="btn btn-primary" type="submit"><Plus size={15} /> Crear</button>
            </form>

            {exams.map((exam) => {
              const hasExercises = (exam.exerciseIds || []).length > 0;
              return (
                <div key={exam.id} className="card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <strong>{exam.title}</strong>
                      <span className={`badge ${exam.status === 'OPEN' ? 'badge-green' : exam.status === 'FINISHED' ? 'badge-gray' : 'badge-yellow'}`}>
                        {exam.status === 'OPEN' ? 'ACTIVA' : exam.status === 'FINISHED' ? 'FINALIZADA' : 'CERRADA'}
                      </span>
                      <span className="badge badge-blue">{exam.duration_minutes || 60} min</span>
                    </div>
                    <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        className="input"
                        type="number"
                        min={5}
                        max={360}
                        defaultValue={exam.duration_minutes || 60}
                        style={{ width: '78px', padding: '0.25rem 0.45rem', fontSize: '0.82rem' }}
                        onBlur={(e) => {
                          const val = Number(e.target.value);
                          if (val >= 5 && val !== (exam.duration_minutes || 60)) {
                            updateExamDuration(exam.id, val);
                          }
                        }}
                        title="Cambiar duración (min)"
                      />
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          setActiveExamId(exam.id);
                          setTab('monitor');
                        }}
                      >
                        Ver en monitor
                      </button>
                      {exam.status !== 'OPEN' ? (
                        <button
                          className="btn btn-success btn-sm"
                          disabled={!hasExercises}
                          title={!hasExercises ? 'Agrega al menos una pregunta antes de abrir la evaluación' : ''}
                          onClick={() => setExamStatus(exam.id, 'OPEN')}
                        >
                          Abrir ingreso
                        </button>
                      ) : (
                        <button className="btn btn-danger btn-sm" onClick={() => setExamStatus(exam.id, 'CLOSED')}>
                          Cerrar ingreso
                        </button>
                      )}
                    </div>
                  </div>

                  {!hasExercises && (
                    <div className="alert alert-warn" style={{ marginBottom: '0.6rem' }}>
                      Esta evaluación aún no tiene preguntas. Marca al menos un ejercicio abajo para poder abrirla.
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.65rem', fontSize: '0.84rem' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(exam.shuffle_questions ?? 1)}
                        onChange={(e) => updateExamSettings(exam.id, { shuffle_questions: e.target.checked })}
                      />
                      <span>Barajar orden de preguntas</span>
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                      <span style={{ color: 'var(--muted)' }}>Preguntas por estudiante (0 = todas):</span>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        max={100}
                        defaultValue={exam.questions_per_student || 0}
                        style={{ width: '70px', padding: '0.2rem 0.45rem', fontSize: '0.82rem' }}
                        onBlur={(e) => {
                          const val = Math.max(0, Number(e.target.value));
                          if (val !== (exam.questions_per_student || 0)) {
                            updateExamSettings(exam.id, { questions_per_student: val });
                          }
                        }}
                      />
                    </label>
                  </div>

                  <div style={{ fontSize: '0.84rem', color: 'var(--muted)', marginBottom: '0.4rem' }}>
                    Selecciona los ejercicios del banco para esta evaluación:
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                    {exercises.map((ex) => {
                      const checked = (exam.exerciseIds || []).includes(ex.id);
                      return (
                        <label key={ex.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.35rem 0.65rem', background: '#0a0a23', borderRadius: '2px', border: '1px solid var(--border)', cursor: 'pointer' }}>
                          <input type="checkbox" checked={checked} onChange={() => toggleExerciseInExam(exam, ex.id)} />
                          <span>{ex.title} ({ex.points} pts)</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
