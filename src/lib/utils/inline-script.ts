/**
 * Component: Inline Script Values
 * Documentation: documentation/backend/services/auth.md
 */

/**
 * A string as a JavaScript literal (quotes included) that is safe inside an HTML <script>:
 * it can end neither the string nor the script element.
 */
export function scriptString(value: string): string {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}
