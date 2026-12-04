'use client';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', padding: '2rem', display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', margin: 0, backgroundColor: '#ffffff', color: '#111111' }}>
        <div style={{ maxWidth: '460px', textAlign: 'center', background: '#ffffff', padding: '2.5rem', borderRadius: '1rem', border: '1px solid #e7e5e4' }}>
          <h1 style={{ fontSize: '1.5rem', fontWeight: 'bold', marginBottom: '0.75rem' }}>Application Error</h1>
          <p style={{ color: '#57534e', marginBottom: '1.5rem', lineHeight: '1.5' }}>
            A critical error occurred while rendering the application. Please try reloading.
          </p>
          <button
            onClick={() => reset()}
            style={{
              backgroundColor: '#111111',
              color: '#ffffff',
              border: 'none',
              padding: '0.625rem 1.5rem',
              borderRadius: '9999px',
              fontWeight: '600',
              cursor: 'pointer',
            }}
          >
            Try Again
          </button>
        </div>
      </body>
    </html>
  );
}
