/**
 * Component: Dialog Toast (short messages of the book details dialog)
 * Documentation: documentation/frontend/components.md
 *
 * Placed right before the action bar and without height of its own, so it floats above the bar however
 * tall that is (library choice, warning, admin buttons) and never covers it.
 */

export function DialogToast({ message, type }: { message: string; type: 'success' | 'error' }) {
  return (
    <div className="relative z-30 h-0">
      <div className="absolute bottom-3 inset-x-4 flex justify-center pointer-events-none">
        <p
          role={type === 'error' ? 'alert' : 'status'}
          className={`max-w-full px-4 py-2.5 rounded-xl shadow-lg text-sm font-medium text-white break-words ${
            type === 'success' ? 'bg-emerald-700' : 'bg-red-600'
          } animate-in fade-in slide-in-from-bottom-2 duration-200`}
        >
          {message}
        </p>
      </div>
    </div>
  );
}
