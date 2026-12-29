@echo off
chcp 65001 >nul
title Evaluacion Java 25 - Servidor LAN

echo ==================================================
echo  Evaluacion Java 25 - Laboratorio LAN (Windows)
echo ==================================================

if not defined PORT set PORT=3000
if not defined JAVA_RELEASE set JAVA_RELEASE=25
if not defined MAX_CONCURRENT_RUNS set MAX_CONCURRENT_RUNS=4

if not exist "lib\junit-platform-console-standalone.jar" (
  echo [AVISO] No se encontro lib\junit-platform-console-standalone.jar
  echo         Las pruebas unitarias JUnit 5 requieren ese archivo en la carpeta lib\
  echo.
)

if not exist "web\dist\index.html" (
  echo [INFO] Compilando frontend y backend...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] Fallo la compilacion.
    pause
    exit /b 1
  )
)

echo [INFO] Iniciando servidor en el puerto %PORT%...
echo [INFO] Permite el puerto %PORT% en el Firewall de Windows si los estudiantes no pueden conectar.
call npm start
pause
