/**
 * Component: Settings Save Result
 * Documentation: documentation/settings-pages.md
 *
 * What the last save said, beside the Save button that started it: the page's top is out of sight there.
 */

import type { Message } from './types';

export function SaveMessage({ message }: { message: Message }) {
  const isError = message.type === 'error';
  return (
    <div role={isError ? 'alert' : 'status'} className="flex-1 basis-64 min-w-0 space-y-2 text-sm break-words">
      <p
        className={`p-3 rounded-lg ${
          isError
            ? 'bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200'
            : 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-200'
        }`}
      >
        {message.text}
      </p>
      {!!message.warnings?.length && (
        <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-200">
          <p className="font-medium">Saved, but please check:</p>
          <ul className="mt-1 list-disc pl-5 space-y-1">
            {message.warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
