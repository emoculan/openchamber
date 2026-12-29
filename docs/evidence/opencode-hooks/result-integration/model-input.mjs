// Check every request, including title generation, without logging model input.
export const hasHookDiagnostic = text =>
  /Hook (?:completed|blocked|warning|failed):|Stop cannot block|openchamberHookStop|hookSpecificOutput|PRIVATE_REASON/.test(text);
