import type { WebSocket } from 'ws';

export interface LiveStudentState {
  studentId: number;
  email: string;
  cedula: string;
  fullName: string;
  examId: number;
  connected: boolean;
  away: boolean;
  locked: boolean;
  infractionCount: number;
  lastEvent: string;
  lastSeenAt: string;
}

export class WsHub {
  private admins = new Set<WebSocket>();
  private students = new Map<string, WebSocket>(); // `${examId}:${studentId}`

  addAdmin(ws: WebSocket) {
    this.admins.add(ws);
    ws.on('close', () => this.admins.delete(ws));
  }

  addStudent(examId: number, studentId: number, ws: WebSocket) {
    const key = `${examId}:${studentId}`;
    this.students.set(key, ws);
    ws.on('close', () => {
      if (this.students.get(key) === ws) {
        this.students.delete(key);
      }
    });
  }

  broadcastToAdmins(payload: unknown) {
    const raw = JSON.stringify(payload);
    for (const ws of this.admins) {
      if (ws.readyState === ws.OPEN) {
        ws.send(raw);
      }
    }
  }

  sendToStudent(examId: number, studentId: number, payload: unknown) {
    const ws = this.students.get(`${examId}:${studentId}`);
    if (ws && ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  disconnectStudent(examId: number, studentId: number, reason: string) {
    const key = `${examId}:${studentId}`;
    const ws = this.students.get(key);
    if (ws) {
      try {
        ws.send(JSON.stringify({ type: 'FORCE_LOGOUT', reason }));
        ws.close();
      } catch {
        // ignore
      }
      this.students.delete(key);
    }
  }
}
