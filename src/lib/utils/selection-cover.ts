/**
 * Component: Cover of an import's own files
 * Documentation: documentation/phase3/file-organization.md
 *
 * A folder can hold several books (a download folder with loose files, a shared folder). When only
 * some of its audio files are imported, a cover counts only if it belongs to them: every audio file
 * in the nearest folder around the cover that holds audio is part of the import.
 */

const toPosix = (file: string) => file.replace(/\\/g, '/');
const parentOf = (file: string) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');

/** The selection's own cover (the last one that belongs to it), relative to the source folder, or undefined: then Audible's is used */
export function coverOfSelection(covers: string[], audioFiles: string[], selectedFiles: string[]): string | undefined {
  const selected = new Set(selectedFiles.map(toPosix));
  const audio = audioFiles.map(toPosix);

  const belongs = (cover: string) => {
    for (let dir = parentOf(toPosix(cover)); ; dir = parentOf(dir)) {
      const around = audio.filter((file) => dir === '' || file.startsWith(`${dir}/`));
      if (around.length > 0) return around.every((file) => selected.has(file));
      if (dir === '') return false;
    }
  };
  return covers.filter(belongs).pop();
}
