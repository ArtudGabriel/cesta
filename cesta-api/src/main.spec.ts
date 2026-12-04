import { readFileSync } from 'fs';
import { resolve } from 'path';

// Sprint 271 (ADR 0082): bootstrap-sync enqueue removido pra evitar OOM
// no boot. Este spec é regressão de source: qualquer PR que re-introduza
// `queue.add('bootstrap-sync', ...)` ou um loop enfileirando adapters em
// paralelo no main.ts quebra aqui antes do deploy. Crons noturnos
// (@nestjs/schedule 03-07 CET, staggered) continuam sendo a fonte única
// de refresh do catálogo.
describe('main.ts bootstrap guard (S271 ADR 0082)', () => {
  const source = readFileSync(resolve(__dirname, 'main.ts'), 'utf8');

  it('não enfileira bootstrap-sync no boot', () => {
    expect(source).not.toMatch(/queue\.add\(\s*['"]bootstrap-sync['"]/);
  });

  it('não loopa slugs enfileirando adapters em paralelo', () => {
    expect(source).not.toMatch(/AUTO_SYNC_ON_BOOT_SLUGS/);
  });

  it('AUTO_SYNC_ON_BOOT=true vira no-op com warn (preserva compat de env)', () => {
    // A env pode continuar seteada no Render; o code degrada pra warn.
    expect(source).toMatch(/AUTO_SYNC_ON_BOOT/);
    expect(source).toMatch(/ignorado|no-op|removido/i);
  });
});
