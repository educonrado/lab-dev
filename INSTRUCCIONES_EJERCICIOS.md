# Guía para crear ejercicios y pruebas unitarias (Java 25 + JUnit 5)

Esta guía explica **qué va en cada caja** del formulario de ejercicios del panel docente y cómo escribir pruebas para **métodos**, **consola (`System.out.println`)** y **entrada por teclado (`Scanner`)**.

---

## Qué va en cada campo

| Campo | Qué debes escribir | Ejemplo |
| :--- | :--- | :--- |
| **Título** | Nombre corto que verá el estudiante. | `Suma de dos números` |
| **ClaseJava** | Nombre exacto de la clase pública Java (sin `.java`, sin espacios). Debe coincidir con el código inicial y con las pruebas. | `Calculadora` |
| **Puntos** | Puntaje máximo del ejercicio. | `10` |
| **Enunciado** | Explicación clara de lo que debe hacer el código + **1 o 2 ejemplos** de entrada/salida esperada. | `Implementa sumar(int a, int b). Ejemplo: sumar(2, 3) -> 5` |
| **Código inicial Java 25** | La plantilla que verá el estudiante al abrir la pregunta. | `public class Calculadora { public static int sumar(int a, int b) { return 0; } }` |
| **Pruebas JUnit 5 VISIBLES** | Clase pública de JUnit 5 con los métodos `@Test` que **sí ve el estudiante** en la columna izquierda y ejecuta con **Verificar tu código**. | `CalculadoraVisibleTest` |
| **Pruebas JUnit 5 OCULTAS** | *(Opcional)* Clase pública de JUnit 5 con casos borde. **No se muestran al estudiante**; solo se ejecutan al pulsar **Finalizar y enviar**. | `CalculadoraHiddenTest` |
| **Código de solución para probar** | *(Opcional, no se guarda)* Pega aquí tu solución correcta y pulsa **Probar pruebas unitarias** para comprobar que tus pruebas compilan y pasan antes de guardar el ejercicio. | Tu solución de referencia |

> **Regla importante:** la clase de pruebas **visibles** y la clase de pruebas **ocultas** deben tener **nombres distintos** (por ejemplo `CalculadoraVisibleTest` y `CalculadoraHiddenTest`), porque ambas se compilan juntas al finalizar la evaluación.

---

## Ejemplo 1: Prueba de método / función (recomendado)

**Código inicial:**
```java
public class Calculadora {
    public static int sumar(int a, int b) {
        return 0;
    }
}
```

**Pruebas visibles:**
```java
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;

public class CalculadoraVisibleTest {
    @Test
    void sumaPositivos() {
        assertEquals(5, Calculadora.sumar(2, 3));
    }

    @Test
    void sumaConNegativo() {
        assertEquals(3, Calculadora.sumar(-1, 4));
    }
}
```

**Pruebas ocultas:**
```java
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;

public class CalculadoraHiddenTest {
    @Test
    void sumaCeros() {
        assertEquals(0, Calculadora.sumar(0, 0));
    }

    @Test
    void sumaNegativos() {
        assertEquals(-15, Calculadora.sumar(-8, -7));
    }
}
```

---

## Ejemplo 2: Prueba de impresión en consola (`System.out.println`)

**Código inicial:**
```java
public class Saludo {
    public static void main(String[] args) {
        // Escribe tu código aquí
    }
}
```

**Pruebas visibles:**
```java
import org.junit.jupiter.api.Test;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import static org.junit.jupiter.api.Assertions.assertEquals;

public class SaludoVisibleTest {
    @Test
    void imprimeHolaMundo() {
        PrintStream original = System.out;
        ByteArrayOutputStream salida = new ByteArrayOutputStream();
        System.setOut(new PrintStream(salida));
        try {
            Saludo.main(new String[]{});
        } finally {
            System.setOut(original);
        }
        assertEquals("Hola Mundo", salida.toString().trim());
    }
}
```

---

## Ejemplo 3: Prueba con entrada por teclado (`Scanner` / `System.in`)

```java
import org.junit.jupiter.api.Test;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.PrintStream;
import static org.junit.jupiter.api.Assertions.assertEquals;

public class DobleVisibleTest {
    @Test
    void calculaElDoble() {
        InputStream inOrig = System.in;
        PrintStream outOrig = System.out;
        ByteArrayOutputStream salida = new ByteArrayOutputStream();
        System.setIn(new ByteArrayInputStream("7\n".getBytes()));
        System.setOut(new PrintStream(salida));
        try {
            Doble.main(new String[]{});
        } finally {
            System.setIn(inOrig);
            System.setOut(outOrig);
        }
        assertEquals("14", salida.toString().trim());
    }
}
```
