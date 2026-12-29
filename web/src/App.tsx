import { useState } from 'react';
import { LoginPage } from './pages/LoginPage';
import { StudentExamPage } from './pages/StudentExamPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';

type Session =
  | { role: 'none' }
  | { role: 'admin'; token: string; username: string }
  | { role: 'student'; token: string; student: any; exam: any };

export default function App() {
  const [session, setSession] = useState<Session>({ role: 'none' });
  const [notice, setNotice] = useState('');

  if (session.role === 'admin') {
    return (
      <AdminDashboardPage
        token={session.token}
        username={session.username}
        onLogout={() => setSession({ role: 'none' })}
      />
    );
  }

  if (session.role === 'student') {
    return (
      <StudentExamPage
        token={session.token}
        student={session.student}
        exam={session.exam}
        onLogout={(msg) => {
          setNotice(msg || '');
          setSession({ role: 'none' });
        }}
      />
    );
  }

  return (
    <>
      {notice && (
        <div className="alert alert-warn" style={{ margin: '1rem auto 0', maxWidth: '460px' }}>
          {notice}
        </div>
      )}
      <LoginPage
        onStudentLogin={(token, student, exam) => {
          setNotice('');
          setSession({ role: 'student', token, student, exam });
        }}
        onAdminLogin={(token, username) => {
          setNotice('');
          setSession({ role: 'admin', token, username });
        }}
      />
    </>
  );
}
