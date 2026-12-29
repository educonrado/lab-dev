import { useEffect, useState, type FormEvent } from 'react';
import { Lock, UserCheck, Shield } from 'lucide-react';
import { apiFetch } from '../api';

interface LoginPageProps {
  onStudentLogin: (token: string, student: any, exam: any) => void;
  onAdminLogin: (token: string, username: string) => void;
}

export function LoginPage({ onStudentLogin, onAdminLogin }: LoginPageProps) {
  const [mode, setMode] = useState<'student' | 'admin'>('student');
  const [status, setStatus] = useState<{ hasOpenExam: boolean; openExamTitle: string | null } | null>(null);
  const [email, setEmail] = useState('');
  const [cedula, setCedula] = useState('');
  const [username, setUsername] = useState('docente');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch<{ hasOpenExam: boolean; openExamTitle: string | null }>('/api/status')
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  const submitStudent = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<any>('/api/auth/student/login', {
        method: 'POST',
        body: JSON.stringify({ email, cedula }),
      });
      onStudentLogin(res.token, res.student, res.exam);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const submitAdmin = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; username: string }>('/api/auth/admin/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      onAdminLogin(res.token, res.username);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem' }}>
      <div className="card" style={{ width: '100%', maxWidth: '460px' }}>
        <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
          <h1 style={{ margin: '0 0 0.35rem', fontSize: '1.45rem' }}>Laboratorio - Developer</h1>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', marginBottom: '1.25rem' }}>
          <button
            type="button"
            className={`btn ${mode === 'student' ? 'btn-primary' : ''}`}
            style={{ justifyContent: 'center' }}
            onClick={() => { setMode('student'); setError(''); }}
          >
            <UserCheck size={16} /> Estudiante
          </button>
          <button
            type="button"
            className={`btn ${mode === 'admin' ? 'btn-primary' : ''}`}
            style={{ justifyContent: 'center' }}
            onClick={() => { setMode('admin'); setError(''); }}
          >
            <Shield size={16} /> Docente
          </button>
        </div>

        {mode === 'student' ? (
          <>
            {status && (
              <div className={`alert ${status.hasOpenExam ? 'alert-success' : 'alert-warn'}`}>
                {status.hasOpenExam
                  ? `Evaluación habilitada: ${status.openExamTitle}`
                  : 'El ingreso aún no está habilitado por el docente.'}
              </div>
            )}
            {error && <div className="alert alert-error">{error}</div>}
            <form onSubmit={submitStudent} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '0.3rem', fontSize: '0.88rem', color: 'var(--muted)' }}>
                  Correo institucional
                </label>
                <input
                  className="input"
                  type="email"
                  required
                  placeholder="estudiante@instituto.edu"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '0.3rem', fontSize: '0.88rem', color: 'var(--muted)' }}>
                  Número de cédula
                </label>
                <input
                  className="input"
                  type="text"
                  required
                  placeholder="0102030405"
                  value={cedula}
                  onChange={(e) => setCedula(e.target.value)}
                />
              </div>
              <button className="btn btn-primary" type="submit" disabled={loading} style={{ justifyContent: 'center', marginTop: '0.4rem' }}>
                <Lock size={16} /> {loading ? 'Verificando...' : 'Ingresar a la evaluación'}
              </button>
            </form>
          </>
        ) : (
          <>
            {error && <div className="alert alert-error">{error}</div>}
            <form onSubmit={submitAdmin} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '0.3rem', fontSize: '0.88rem', color: 'var(--muted)' }}>
                  Usuario docente
                </label>
                <input
                  className="input"
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '0.3rem', fontSize: '0.88rem', color: 'var(--muted)' }}>
                  Contraseña
                </label>
                <input
                  className="input"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              <button className="btn btn-primary" type="submit" disabled={loading} style={{ justifyContent: 'center', marginTop: '0.4rem' }}>
                <Shield size={16} /> {loading ? 'Ingresando...' : 'Entrar al panel docente'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
