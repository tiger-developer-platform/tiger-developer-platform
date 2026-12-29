import type { DatabaseType, MigrationNaming, MigrationOptions } from '@tiger-developer-platform/contracts';

import { inputClass } from '../../../../core/components/Modal';
import { hintClass, NumberField, Segmented, Toggle } from '../../../../core/components/settingsControls';
import { hasReadUncommitted } from '../../lib/migration';

const fieldLabel = 'mb-1.5 block text-xs font-medium text-(--c-9ca3af)';

/** Settings for all tables of the migration. */
export default function MigrationOptionsPanel({
  options,
  onChange,
  naming,
  namings,
  onNaming,
  name,
  onName,
  sourceType,
}: {
  options: MigrationOptions;
  onChange: (options: MigrationOptions) => void;
  naming: MigrationNaming;
  namings: Array<[MigrationNaming, string]>;
  onNaming: (naming: MigrationNaming) => void;
  name: string;
  onName: (name: string) => void;
  sourceType: DatabaseType | undefined;
}) {
  const set = (patch: Partial<MigrationOptions>) => onChange({ ...options, ...patch });
  return (
    <aside aria-label="Migration settings" className="w-60 shrink-0 space-y-5 overflow-y-auto border-l border-(--c-292d36) p-4">
      <div>
        <label htmlFor="migration-name" className={fieldLabel}>Name</label>
        <input id="migration-name" value={name} maxLength={200} placeholder="Optional" onChange={(event) => onName(event.target.value)} className={inputClass} />
      </div>

      <div>
        <span className={fieldLabel}>Rows whose key is there already</span>
        <Segmented
          compact
          label="Rows whose key is there already"
          value={options.writeMode}
          options={[['insert', 'Error'], ['skip', 'Skip'], ['update', 'Update']]}
          onChange={(writeMode) => set({ writeMode })}
        />
        <p className={hintClass}>{options.writeMode === 'insert' ? 'All rows are added: the fastest way.' : 'Rows are matched by the key of the target table. Slower than adding.'}</p>
      </div>

      <div>
        <label htmlFor="migration-naming" className={fieldLabel}>Names of created tables and columns</label>
        <select id="migration-naming" value={naming} onChange={(event) => onNaming(event.target.value as MigrationNaming)} className={inputClass}>
          {namings.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="migration-parallel" className={fieldLabel}>Parallel connections</label>
        <NumberField id="migration-parallel" value={options.parallel} min={1} max={8} onChange={(parallel) => set({ parallel })} suffix="per side" />
        <p className={hintClass}>More is faster, and more load on both databases. Tables under about 50,000 rows are read by one. The connection limit in the settings of a connection can allow fewer.</p>
      </div>

      <div>
        <label htmlFor="migration-batch" className={fieldLabel}>Rows per commit</label>
        <NumberField id="migration-batch" value={options.batchRows} min={1} max={50000} step={1000} onChange={(batchRows) => set({ batchRows })} />
        <p className={hintClass}>Small transactions keep locks short. Rows with large values are committed sooner.</p>
      </div>

      <div>
        <label htmlFor="migration-speed" className={fieldLabel}>Speed limit</label>
        <NumberField id="migration-speed" value={options.rowsPerSecond} min={0} max={100000000} step={1000} className="w-28" onChange={(rowsPerSecond) => set({ rowsPerSecond })} suffix="rows/s" />
        <p className={hintClass}>0: none. Spares a system that people are working on.</p>
      </div>

      <div>
        <label htmlFor="migration-errors" className={fieldLabel}>Rejected rows allowed per table</label>
        <NumberField id="migration-errors" value={options.maxErrors} min={0} max={1000000} onChange={(maxErrors) => set({ maxErrors })} />
        <p className={hintClass}>Rows the target refuses are listed and left out, up to this many.</p>
      </div>

      <Toggle checked={options.trimChar} onChange={(trimChar) => set({ trimChar })} label="Trim CHAR columns" hint="Removes the spaces that fill up fixed-length text." />
      <Toggle checked={options.verify} onChange={(verify) => set({ verify })} label="Count rows at the end" hint="Compares both sides. Reads the whole tables once more." />
      {hasReadUncommitted(sourceType) && (
        <Toggle checked={options.readUncommitted} onChange={(readUncommitted) => set({ readUncommitted })} label="Read uncommitted rows" hint="Never waits for other transactions, but may copy changes that are rolled back later." />
      )}
    </aside>
  );
}
