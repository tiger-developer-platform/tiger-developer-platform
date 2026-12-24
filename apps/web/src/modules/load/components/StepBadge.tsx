import { Database, Timer } from '../../../core/icons';
import { METHOD_COLORS, methodShort } from '../../../core/lib/methodStyle';
import type { PlanStep } from '../lib/planSteps';

/** Method of a request step, or the icon of another step. */
export default function StepBadge({ step, request }: Pick<PlanStep, 'step' | 'request'>) {
  if (step.kind === 'delay') return <Timer size={12} className="text-(--c-858d9b)" />;
  if (step.kind === 'query') return <Database size={12} className="text-sky-400" />;
  return <span className={`font-mono text-[9.5px] font-bold ${request ? METHOD_COLORS[request.method] : 'text-red-400'}`}>{request ? methodShort(request.method) : '!'}</span>;
}
