import type { Binding } from '../Binding.js';
import { ScalarValue } from '../CypherValue.js';
import type { IOperator } from './IOperator.js';
import type { IOptionalPlan } from './OptionalApply.js';

/**
 * The engine form of a pattern predicate (openCypher's EXISTS): for each outer row it runs a correlated inner plan
 * and sets a boolean column to whether that plan has at least one match. The inner plan is iterated at most once per
 * row (short-circuit on the first match), and the outer row is always emitted carrying the new column, so a Filter
 * above can read it like any variable. The inner plan's own variables never leak into the outer row.
 */
export class ExistsApply implements IOperator
{
    constructor(
        private readonly child: IOperator,
        private readonly plan: IOptionalPlan,
        private readonly column: string,
    )
    {
    }

    public async *Rows(): AsyncIterable<Binding>
    {
        for await (const row of this.child.Rows())
        {
            let matched = false;
            for await (const _match of this.plan.Build(row).Rows())
            {
                matched = true;
                break;
            }
            yield row.With(this.column, new ScalarValue(matched));
        }
    }

    public Inputs(): readonly IOperator[]
    {
        return [this.child];
    }
}
