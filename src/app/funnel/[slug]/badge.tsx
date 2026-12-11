/** The blue verified tick, next to her name in the head and the bar. */
export function Badge({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-label="verified">
      <path
        fill="#0095F6"
        d="M12 1.2l2.45 1.9 3.05-.35 1.1 2.9 2.9 1.1-.35 3.05L23 12l-1.85 2.2.35 3.05-2.9 1.1-1.1 2.9-3.05-.35L12 22.8l-2.45-1.9-3.05.35-1.1-2.9-2.9-1.1.35-3.05L1 12l1.85-2.2-.35-3.05 2.9-1.1 1.1-2.9 3.05.35z"
      />
      <path d="M7.2 12.4l3.1 3.1 6.5-6.6" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
