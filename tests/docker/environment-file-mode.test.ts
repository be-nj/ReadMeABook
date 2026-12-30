/**
 * Component: /etc/environment file mode — Tests
 * Documentation: documentation/deployment/unified.md
 */

import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n');

describe('/etc/environment (holds the secrets of the installation)', () => {
  it('is closed to other users before the secrets are written, and stays readable for postgres', () => {
    const entrypoint = read('docker/unified/entrypoint.sh');
    const restrict = entrypoint.indexOf('chown postgres:root /etc/environment && chmod 640 /etc/environment');

    expect(restrict).toBeGreaterThan(-1);
    expect(restrict).toBeLessThan(entrypoint.indexOf('cat > /etc/environment'));
    // The reason for the owner: this script runs as postgres and reads the file
    expect(read('docker/unified/postgres-start.sh')).toContain('source /etc/environment');
    expect(read('docker/unified/supervisord.conf')).toMatch(/\[program:postgresql\][^[]*\nuser=postgres\n/);
  });
});
