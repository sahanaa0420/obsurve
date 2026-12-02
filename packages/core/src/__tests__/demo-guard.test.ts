import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { demoDbProblem } from '../demo-guard';

const home = mkdtempSync(join(tmpdir(), 'guard-'));
mkdirSync(join(home, '.obsurve'));

it('refuses the real db, OBSURVE_DB_PATH, directories and non-demo files', () => {
  expect(demoDbProblem(join(home, '.obsurve', 'data.db'), {}, home)).toMatch(/real obsurve database/);
  expect(demoDbProblem(join(home, 'x', '..', '.obsurve', 'data.db'), {}, home)).toMatch(/real obsurve database/);
  expect(demoDbProblem(join(home, 'mine.db'), { OBSURVE_DB_PATH: join(home, 'mine.db') }, home)).toMatch(/OBSURVE_DB_PATH/);
  expect(demoDbProblem(home, {}, home)).toMatch(/directory/);
  writeFileSync(join(home, 'other.db'), '');
  expect(demoDbProblem(join(home, 'other.db'), {}, home)).toMatch(/containing 'demo'/);
});

it('allows missing files and existing demo files', () => {
  expect(demoDbProblem(join(home, 'new.db'), {}, home)).toBeNull();
  writeFileSync(join(home, 'demo.db'), '');
  expect(demoDbProblem(join(home, 'demo.db'), {}, home)).toBeNull();
});
