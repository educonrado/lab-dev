import { parse } from 'csv-parse/sync';

export interface ParsedStudent {
  email: string;
  cedula: string;
  fullName: string;
}

export interface CsvImportResult {
  valid: ParsedStudent[];
  errors: Array<{ row: number; reason: string }>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function pickColumn(record: Record<string, string>, candidates: string[]): string {
  for (const key of Object.keys(record)) {
    const normalized = key.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (candidates.includes(normalized)) {
      return (record[key] ?? '').trim();
    }
  }
  return '';
}

export function parseStudentsCsv(csvText: string): CsvImportResult {
  const cleaned = csvText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return { valid: [], errors: [{ row: 0, reason: 'El archivo CSV está vacío.' }] };
  }

  let records: Record<string, string>[];
  try {
    records = parse(cleaned, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    }) as Record<string, string>[];
  } catch (err) {
    return {
      valid: [],
      errors: [{ row: 0, reason: `Error al leer CSV: ${(err as Error).message}` }],
    };
  }

  const valid: ParsedStudent[] = [];
  const errors: Array<{ row: number; reason: string }> = [];
  const seenEmails = new Set<string>();
  const seenCedulas = new Set<string>();

  records.forEach((record, index) => {
    const rowNum = index + 2; // 1-based + header
    const email = pickColumn(record, ['correo', 'email', 'mail', 'correo electronico']).toLowerCase();
    const cedula = pickColumn(record, ['cedula', 'ci', 'identificacion', 'dni', 'numero de cedula']);
    const fullName = pickColumn(record, ['nombre', 'nombres', 'nombre completo', 'name', 'full_name', 'estudiante']);

    if (!email || !EMAIL_RE.test(email)) {
      errors.push({ row: rowNum, reason: `Correo inválido o vacío: "${email}"` });
      return;
    }
    if (!cedula) {
      errors.push({ row: rowNum, reason: 'Número de cédula vacío.' });
      return;
    }
    if (seenEmails.has(email)) {
      errors.push({ row: rowNum, reason: `Correo duplicado en el CSV: "${email}"` });
      return;
    }
    if (seenCedulas.has(cedula)) {
      errors.push({ row: rowNum, reason: `Cédula duplicada en el CSV: "${cedula}"` });
      return;
    }

    seenEmails.add(email);
    seenCedulas.add(cedula);
    valid.push({ email, cedula, fullName });
  });

  return { valid, errors };
}
