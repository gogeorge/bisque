/** The boundary: one shape, one dashed line through it. */
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" width="24" height="24" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="currentColor" />
      <path d="M16 5v22" stroke="#fff" strokeWidth="2.5" strokeDasharray="3.5 3" />
    </svg>
  );
}
