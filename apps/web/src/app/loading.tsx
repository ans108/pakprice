export default function Loading() {
  return (
    <div
      className="flex items-center justify-center min-h-[60vh]"
      role="status"
      aria-label="Loading"
    >
      <div className="flex flex-col items-center gap-4">
        <div className="relative w-10 h-10">
          <div className="absolute inset-0 rounded-full border-4 border-[#E7E5E4]" />
          <div className="absolute inset-0 rounded-full border-4 border-[#111111] border-t-transparent animate-spin" />
        </div>
        <p className="text-sm text-[#78716C]">Loading...</p>
      </div>
    </div>
  );
}
