import { connectionMonogram } from './lib/connectionDisplay';
import { databases, databaseTypes } from './lib/databases';

/** About window section: the supported databases. */
export default function DatabaseAbout() {
  return (
    <>
      <p className="mb-2.5 text-center text-[10px] font-semibold uppercase tracking-[0.08em] text-(--c-626b7a)">
        Supported databases
      </p>
      <ul className="flex flex-wrap justify-center gap-1.5">
        {databaseTypes.map((type) => (
          <li
            key={type}
            title={databases[type].label}
            className="flex items-center gap-1.5 rounded-md border border-(--c-2b303b) py-0.5 pl-1 pr-2 text-[11px] text-(--c-9ca3af)"
          >
            <span className="flex h-4 min-w-5 items-center justify-center rounded-[3px] bg-(--c-252a34) px-0.5 text-[8.5px] font-semibold tracking-wide text-(--c-858d9b)">
              {connectionMonogram(type)}
            </span>
            {databases[type].label}
          </li>
        ))}
      </ul>
    </>
  );
}
