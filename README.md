# Plataforma LAN de Evaluaciones — Java 25

Aplicación web ligera y **100% offline** para tomar evaluaciones de programación de **Fundamentos de Java 25** en un laboratorio con red LAN (Windows, ~20 estudiantes simultáneos).

## Características principales
- **Acceso restringido por CSV**: importa `correo,cedula[,nombre]` desde el panel docente.
- **Apertura manual**: los estudiantes solo ingresan cuando el docente habilita la evaluación.
- **Sesión única con desbloqueo manual**: si un estudiante cierra el navegador, pierde conexión o intenta entrar desde otro equipo, queda bloqueado hasta que el docente pulse **Desbloquear**.
- **Anti-copia y monitoreo en tiempo real**: pantalla completa obligatoria, bloqueo de copiar/cortar/pegar/arrastrar/clic derecho y alertas en vivo vía WebSocket.
- **Compilación y pruebas unitarias Java 25 + JUnit 5**: cola de concurrencia (`MAX_CONCURRENT_RUNS=4`), límite de memoria (`-Xmx128m`) y *timeout* con terminación limpia (`taskkill /T /F` en Windows).
- **Exportación de resultados a CSV**: puntaje, ejercicios enviados e infracciones por estudiante.

## Requisitos en la PC del docente (Windows)
1. **Node.js 24+**
2. **JDK 25** (`javac` y `java` en el `PATH`)
3. **JUnit 5 Console Standalone JAR**: descarga una sola vez (cuando tengas internet) `junit-platform-console-standalone-*.jar` desde Maven Central y guárdalo como:
   ```text
   lib\junit-platform-console-standalone.jar
   ```

## Instalación y compilación (una sola vez)
```powershell
npm run install:all
npm run build
```

## Arranque en el laboratorio
Antes del primer arranque, crea el archivo local `.env` a partir de la plantilla:

```powershell
Copy-Item .env.example .env
```

Completa `ADMIN_USER` y `ADMIN_PASS` con las credenciales del docente. Genera un valor aleatorio para `JWT_SECRET` (mínimo 32 caracteres), por ejemplo:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Guarda ese valor en `.env`. No compartas ni subas ese archivo; `.env.example` es solo una plantilla y no contiene secretos. Estas variables se usan únicamente en el servidor, no en el frontend.

Luego, haz doble clic en **`start.bat`** o ejecuta en PowerShell:
```powershell
.\start.ps1 -Port 3000
```
La consola mostrará la IP de red LAN (`http://<IP_DOCENTE>:3000`) que debes compartir a los estudiantes.

- **Archivo de ejemplo para importar estudiantes**: `estudiantes-ejemplo.csv`
