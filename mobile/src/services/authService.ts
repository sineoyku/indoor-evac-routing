import { AuthSession, StoredStudentAccount } from '../types/evacuation';

export const STUDENT_EMAIL_DOMAIN = '@std.izmirekonomi.edu.tr';
export const ADMIN_USERNAME = 'admin';
export const ADMIN_PASSWORD = 'admin123';
export const MIN_STUDENT_PASSWORD_LENGTH = 4;

export type StudentEmailNormalizationResult =
  | { ok: true; email: string; prefix: string }
  | { ok: false; error: string };

export type StudentRegisterResult =
  | { ok: true; session: AuthSession; accounts: StoredStudentAccount[] }
  | { ok: false; error: string };

export type AuthLoginResult =
  | { ok: true; session: AuthSession }
  | { ok: false; error: string };

export function normalizeStudentEmailInput(
  rawInput: string
): StudentEmailNormalizationResult {
  const cleaned = rawInput.trim().toLowerCase();

  if (cleaned.length === 0) {
    return {
      ok: false,
      error: 'Please enter your IEU student username.',
    };
  }

  let prefix = cleaned;
  if (cleaned.endsWith(STUDENT_EMAIL_DOMAIN)) {
    prefix = cleaned.slice(0, -STUDENT_EMAIL_DOMAIN.length);
  } else if (cleaned.includes('@')) {
    return {
      ok: false,
      error:
        'Enter only your IEU student username before @std.izmirekonomi.edu.tr.',
    };
  }

  if (prefix.includes('@')) {
    return {
      ok: false,
      error:
        'Enter only your IEU student username before @std.izmirekonomi.edu.tr.',
    };
  }

  if (prefix.length === 0) {
    return {
      ok: false,
      error: 'Please enter your IEU student username.',
    };
  }

  if (!/^[a-z0-9._-]+$/.test(prefix)) {
    return {
      ok: false,
      error:
        'Student username may only contain letters, numbers, dots, hyphens, and underscores.',
    };
  }

  return {
    ok: true,
    prefix,
    email: `${prefix}${STUDENT_EMAIL_DOMAIN}`,
  };
}

export function registerStudentAccount(
  accounts: StoredStudentAccount[],
  rawUsername: string,
  password: string
): StudentRegisterResult {
  const normalized = normalizeStudentEmailInput(rawUsername);
  if (!normalized.ok) {
    return normalized;
  }

  if (!password || password.length < MIN_STUDENT_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${MIN_STUDENT_PASSWORD_LENGTH} characters.`,
    };
  }

  const alreadyExists = accounts.some(
    (account) => account.email.trim().toLowerCase() === normalized.email
  );
  if (alreadyExists) {
    return {
      ok: false,
      error: 'This student email is already registered. Please log in.',
    };
  }

  const nextAccount: StoredStudentAccount = {
    email: normalized.email,
    password,
  };

  return {
    ok: true,
    session: {
      role: 'student',
      identifier: normalized.email,
    },
    accounts: [...accounts, nextAccount],
  };
}

export function authenticateStudent(
  accounts: StoredStudentAccount[],
  rawUsername: string,
  password: string
): AuthLoginResult {
  const normalized = normalizeStudentEmailInput(rawUsername);
  if (!normalized.ok) {
    return normalized;
  }

  if (!password || password.length === 0) {
    return {
      ok: false,
      error: 'Please enter your password.',
    };
  }

  const matched = accounts.find(
    (account) => account.email.trim().toLowerCase() === normalized.email
  );
  if (!matched) {
    return {
      ok: false,
      error: 'Account not found. Please register first.',
    };
  }

  if (matched.password !== password) {
    return {
      ok: false,
      error: 'Incorrect password. Please try again.',
    };
  }

  return {
    ok: true,
    session: {
      role: 'student',
      identifier: normalized.email,
    },
  };
}

export function authenticateAdmin(
  username: string,
  password: string
): AuthLoginResult {
  if (username.trim() === ADMIN_USERNAME && password === ADMIN_PASSWORD) {
    return {
      ok: true,
      session: {
        role: 'admin',
        identifier: ADMIN_USERNAME,
      },
    };
  }

  return {
    ok: false,
    error: 'Invalid admin username or password.',
  };
}
