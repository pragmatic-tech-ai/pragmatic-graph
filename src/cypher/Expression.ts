import { ComparisonOp, BooleanOp, ArithmeticOp } from './CypherEnums.js';
import { EvalContext } from './Binding.js';
import { CypherValue, ScalarValue, NullValue, NodeValue, type CypherScalar } from './CypherValue.js';
import { CypherSemanticError } from './CypherError.js';
import { ScalarSemantics } from './ScalarSemantics.js';
import { ListValue, MapValue } from './StructuredValues.js';
import { FunctionRegistry } from './FunctionRegistry.js';
import type { PatternPath } from './PatternPath.js';

export abstract class Expression
{
    public abstract Evaluate(ctx: EvalContext): CypherValue;
    public abstract DefaultName(): string;
    // Canonical, prefix-tagged, recursive identity: equal keys iff structurally the same expression.
    public abstract StructuralKey(): string;
    // Top-down structural rewrite: replacer(node) wins (returned as-is, not recursed into); otherwise a NEW node of the
    // same type is built with each child rewritten. Never mutates.
    public abstract Rewrite(replacer: (e: Expression) => Expression | undefined): Expression;

    public CollectVariables(into: Set<string>): void
    {
        // Leaf expressions with no variables override nothing.
    }

    public ContainsAggregate(): boolean
    {
        // Leaf and non-composite expressions carry no aggregate by default.
        return false;
    }
}

export class VariableRef extends Expression
{
    constructor(public readonly Variable: string)
    {
        super();
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        return ctx.Binding.Get(this.Variable) ?? NullValue.Instance;
    }

    public StructuralKey(): string
    {
        return `var:${JSON.stringify(this.Variable)}`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? this;
    }

    public DefaultName(): string
    {
        return this.Variable;
    }

    public CollectVariables(into: Set<string>): void
    {
        into.add(this.Variable);
    }
}

export class PropertyAccess extends Expression
{
    private static readonly Separator = '.';

    constructor(public readonly Variable: string, public readonly Property: string)
    {
        super();
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const target = ctx.Binding.Get(this.Variable);
        if (target instanceof MapValue) return target.Get(this.Property) ?? NullValue.Instance;
        if (!(target instanceof NodeValue)) return NullValue.Instance;
        const value = target.Field(this.Property);
        return value === undefined || value === null ? NullValue.Instance : new ScalarValue(value);
    }

    public StructuralKey(): string
    {
        return `prop:${JSON.stringify(this.Variable)}.${JSON.stringify(this.Property)}`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? this;
    }

    public DefaultName(): string
    {
        return `${this.Variable}${PropertyAccess.Separator}${this.Property}`;
    }

    public CollectVariables(into: Set<string>): void
    {
        into.add(this.Variable);
    }
}

export class Literal extends Expression
{
    constructor(private readonly value: CypherScalar | null)
    {
        super();
    }

    public get Value(): CypherScalar | null
    {
        return this.value;
    }

    public Evaluate(): CypherValue
    {
        return this.value === null ? NullValue.Instance : new ScalarValue(this.value);
    }

    public StructuralKey(): string
    {
        // JSON.stringify renders NaN/+-Infinity as null, which would collide with the null literal.
        if (typeof this.value === 'number' && !Number.isFinite(this.value)) return `lit:num:${String(this.value)}`;
        // Int64 and temporal literals are tagged by their typed key (an Int64 2 differs from the Float64 2.0).
        if (this.value !== null && typeof this.value !== 'number' && typeof this.value !== 'string' && typeof this.value !== 'boolean')
        {
            return `lit:${ScalarSemantics.TypedKey(this.value)}`;
        }
        return `lit:${JSON.stringify(this.value)}`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? this;
    }

    public DefaultName(): string
    {
        return this.value === null ? String(this.value) : ScalarSemantics.Text(this.value);
    }
}

export class ValueLiteral extends Expression
{
    private static readonly Label = 'value';

    constructor(private readonly value: CypherValue)
    {
        super();
    }

    public Evaluate(): CypherValue
    {
        return this.value;
    }

    public StructuralKey(): string
    {
        return `val:${this.value.TypedKey()}`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? this;
    }

    public DefaultName(): string
    {
        return ValueLiteral.Label;
    }

    public CollectVariables(): void
    {
    }
}

export class Parameter extends Expression
{
    private static readonly MissingPrefix = 'parameter $';

    constructor(public readonly Name: string)
    {
        super();
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const value = ctx.Parameters.get(this.Name);
        if (value === undefined) throw new CypherSemanticError(`${Parameter.MissingPrefix}${this.Name} not supplied`);
        return value;
    }

    public StructuralKey(): string
    {
        return `param:${JSON.stringify(this.Name)}`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? this;
    }

    public DefaultName(): string
    {
        return `$${this.Name}`;
    }
}

export class Comparison extends Expression
{
    private static readonly Label = 'comparison';

    constructor(private readonly left: Expression, private readonly op: ComparisonOp, private readonly right: Expression)
    {
        super();
    }

    public get Left(): Expression
    {
        return this.left;
    }

    public get Op(): ComparisonOp
    {
        return this.op;
    }

    public get Right(): Expression
    {
        return this.right;
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const l = this.left.Evaluate(ctx);
        const r = this.right.Evaluate(ctx);
        if (!(l instanceof ScalarValue) || !(r instanceof ScalarValue)) return new ScalarValue(false);
        return new ScalarValue(ScalarSemantics.Compare(l.Value, this.op, r.Value));
    }

    public StructuralKey(): string
    {
        return `cmp:${this.op}(${this.left.StructuralKey()},${this.right.StructuralKey()})`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new Comparison(this.left.Rewrite(replacer), this.op, this.right.Rewrite(replacer));
    }

    public DefaultName(): string
    {
        return Comparison.Label;
    }

    public CollectVariables(into: Set<string>): void
    {
        this.left.CollectVariables(into);
        this.right.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        return this.left.ContainsAggregate() || this.right.ContainsAggregate();
    }
}

export class BooleanExpression extends Expression
{
    private static readonly Label = 'boolean';
    private static readonly UnknownOp = 'unknown boolean operator';

    constructor(private readonly op: BooleanOp, private readonly operands: readonly Expression[])
    {
        super();
    }

    public get Op(): BooleanOp
    {
        return this.op;
    }

    public get Operands(): readonly Expression[]
    {
        return this.operands;
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        switch (this.op)
        {
            case BooleanOp.Not: return new ScalarValue(!BooleanExpression.Truthy(this.operands[0]!.Evaluate(ctx)));
            case BooleanOp.And: return new ScalarValue(this.operands.every((o) => BooleanExpression.Truthy(o.Evaluate(ctx))));
            case BooleanOp.Or: return new ScalarValue(this.operands.some((o) => BooleanExpression.Truthy(o.Evaluate(ctx))));
        }
        throw new Error(BooleanExpression.UnknownOp);
    }

    public static Truthy(v: CypherValue): boolean
    {
        return v instanceof ScalarValue && v.Value === true;
    }

    public StructuralKey(): string
    {
        return `bool:${this.op}(${this.operands.map((o) => o.StructuralKey()).join(',')})`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new BooleanExpression(this.op, this.operands.map((o) => o.Rewrite(replacer)));
    }

    public DefaultName(): string
    {
        return BooleanExpression.Label;
    }

    public CollectVariables(into: Set<string>): void
    {
        for (const o of this.operands) o.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        return this.operands.some((o) => o.ContainsAggregate());
    }
}

/**
 * A pattern predicate in a WHERE clause: a path with at least one relationship, used as a boolean (openCypher's
 * EXISTS-style existential). It is never evaluated like a scalar expression — it needs the graph, which an
 * EvalContext does not carry — so the planner lifts each one into an ExistsApply that binds a boolean column, and
 * replaces the predicate with a reference to that column. Reaching Evaluate means the planner failed to lift it.
 */
export class PatternPredicate extends Expression
{
    private static readonly Label = 'exists';
    private static readonly NotPlanned = 'a pattern predicate must be lifted by the planner, not evaluated';
    private static readonly KeyPrefix = 'pattern:';

    constructor(public readonly Path: PatternPath)
    {
        super();
    }

    public Evaluate(): CypherValue
    {
        throw new CypherSemanticError(PatternPredicate.NotPlanned);
    }

    public DefaultName(): string
    {
        return PatternPredicate.Label;
    }

    public StructuralKey(): string
    {
        const nodes = this.Path.Nodes.map((n) => `(${n.Variable ?? ''}:${n.Label ?? ''}{${PatternPredicate.PropKey(n.Properties)}})`).join('');
        const rels = this.Path.Rels.map((r) => `[${r.Variable ?? ''}:${r.RelType ?? ''}:${r.Direction}:${r.MinHops ?? ''}..${r.MaxHops ?? ''}{${PatternPredicate.PropKey(r.Properties)}}]`).join('');
        return `${PatternPredicate.KeyPrefix}${nodes}${rels}`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        // A pattern predicate holds a PatternPath, not child expressions, so there is nothing to recurse into.
        return replacer(this) ?? this;
    }

    // A pattern predicate's variables are existentially scoped: one already in scope correlates, one that is not is
    // fresh to the predicate. Neither is a required outer binding, so it contributes nothing to scope validation and
    // inherits the no-op CollectVariables.

    private static PropKey(props: ReadonlyMap<string, CypherScalar>): string
    {
        return [...props.keys()].sort().map((k) => `${k}=${String(props.get(k))}`).join(',');
    }
}

export class IsNullExpression extends Expression
{
    private static readonly Label = 'isNull';

    constructor(private readonly operand: Expression, private readonly negated: boolean)
    {
        super();
    }

    public get Operand(): Expression
    {
        return this.operand;
    }

    public get Negated(): boolean
    {
        return this.negated;
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const isNull = this.operand.Evaluate(ctx) instanceof NullValue;
        return new ScalarValue(this.negated ? !isNull : isNull);
    }

    public StructuralKey(): string
    {
        return `isnull:${this.negated}(${this.operand.StructuralKey()})`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new IsNullExpression(this.operand.Rewrite(replacer), this.negated);
    }

    public DefaultName(): string
    {
        return IsNullExpression.Label;
    }

    public CollectVariables(into: Set<string>): void
    {
        this.operand.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        return this.operand.ContainsAggregate();
    }
}

export class InExpression extends Expression
{
    public static readonly NotAList = 'IN expects a list on its right side';
    private static readonly Label = 'in';

    /** `source`: a list-valued expression (a parameter) the operand is looked up in, instead of the literal `list`. */
    constructor(private readonly operand: Expression, private readonly list: readonly Expression[], private readonly source?: Expression)
    {
        super();
    }

    public get Operand(): Expression
    {
        return this.operand;
    }

    public get List(): readonly Expression[]
    {
        return this.list;
    }

    public get Source(): Expression | undefined
    {
        return this.source;
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const v = this.operand.Evaluate(ctx);
        if (this.source !== undefined)
        {
            const items = this.source.Evaluate(ctx);
            if (items instanceof NullValue) return NullValue.Instance;
            if (!(items instanceof ListValue)) throw new CypherSemanticError(InExpression.NotAList);
            if (v instanceof NullValue) return items.Items.length === 0 ? new ScalarValue(false) : NullValue.Instance;
            if (!(v instanceof ScalarValue)) return new ScalarValue(false);
            return new ScalarValue(items.Items.some((x) => x instanceof ScalarValue && ScalarSemantics.Equals(x.Value, v.Value)));
        }
        if (!(v instanceof ScalarValue)) return new ScalarValue(false);
        const found = this.list.some((e) =>
        {
            const x = e.Evaluate(ctx);
            return x instanceof ScalarValue && ScalarSemantics.Equals(x.Value, v.Value);
        });
        return new ScalarValue(found);
    }

    public StructuralKey(): string
    {
        return `in:(${this.operand.StructuralKey()},[${this.list.map((e) => e.StructuralKey()).join(',')}]${this.source === undefined ? '' : `,${this.source.StructuralKey()}`})`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new InExpression(this.operand.Rewrite(replacer), this.list.map((e) => e.Rewrite(replacer)), this.source?.Rewrite(replacer));
    }

    public DefaultName(): string
    {
        return InExpression.Label;
    }

    public CollectVariables(into: Set<string>): void
    {
        this.operand.CollectVariables(into);
        for (const e of this.list) e.CollectVariables(into);
        this.source?.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        return this.operand.ContainsAggregate() || this.list.some((e) => e.ContainsAggregate()) || (this.source?.ContainsAggregate() ?? false);
    }
}

export class ArithmeticExpression extends Expression
{
    private static readonly Label = 'arithmetic';

    constructor(private readonly left: Expression, private readonly op: ArithmeticOp, private readonly right: Expression)
    {
        super();
    }

    public get Left(): Expression
    {
        return this.left;
    }

    public get Op(): ArithmeticOp
    {
        return this.op;
    }

    public get Right(): Expression
    {
        return this.right;
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const l = this.left.Evaluate(ctx);
        const r = this.right.Evaluate(ctx);
        if (!(l instanceof ScalarValue) || !(r instanceof ScalarValue)) return NullValue.Instance;
        const result = ScalarSemantics.Arithmetic(l.Value, this.op, r.Value);
        return result === undefined ? NullValue.Instance : new ScalarValue(result);
    }

    public StructuralKey(): string
    {
        return `arith:${this.op}(${this.left.StructuralKey()},${this.right.StructuralKey()})`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new ArithmeticExpression(this.left.Rewrite(replacer), this.op, this.right.Rewrite(replacer));
    }

    public DefaultName(): string
    {
        return ArithmeticExpression.Label;
    }

    public CollectVariables(into: Set<string>): void
    {
        this.left.CollectVariables(into);
        this.right.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        return this.left.ContainsAggregate() || this.right.ContainsAggregate();
    }
}

export class UnaryMinus extends Expression
{
    private static readonly Label = 'negate';

    constructor(private readonly operand: Expression)
    {
        super();
    }

    public get Operand(): Expression
    {
        return this.operand;
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const v = this.operand.Evaluate(ctx);
        const negated = v instanceof ScalarValue ? ScalarSemantics.Negate(v.Value) : undefined;
        return negated === undefined ? NullValue.Instance : new ScalarValue(negated);
    }

    public StructuralKey(): string
    {
        return `neg:(${this.operand.StructuralKey()})`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new UnaryMinus(this.operand.Rewrite(replacer));
    }

    public DefaultName(): string
    {
        return UnaryMinus.Label;
    }

    public CollectVariables(into: Set<string>): void
    {
        this.operand.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        return this.operand.ContainsAggregate();
    }
}

export class ListLiteral extends Expression
{
    private static readonly Label = 'list';

    constructor(private readonly items: readonly Expression[])
    {
        super();
    }

    public get Items(): readonly Expression[]
    {
        return this.items;
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        return new ListValue(this.items.map((i) => i.Evaluate(ctx)));
    }

    public StructuralKey(): string
    {
        return `list:[${this.items.map((i) => i.StructuralKey()).join(',')}]`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new ListLiteral(this.items.map((i) => i.Rewrite(replacer)));
    }

    public DefaultName(): string
    {
        return ListLiteral.Label;
    }

    public CollectVariables(into: Set<string>): void
    {
        for (const i of this.items) i.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        return this.items.some((i) => i.ContainsAggregate());
    }
}

export class MapLiteral extends Expression
{
    private static readonly Label = 'map';

    constructor(private readonly entries: ReadonlyMap<string, Expression>)
    {
        super();
    }

    public get Entries(): ReadonlyMap<string, Expression>
    {
        return this.entries;
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const out = new Map<string, CypherValue>();
        for (const [k, e] of this.entries) out.set(k, e.Evaluate(ctx));
        return new MapValue(out);
    }

    public StructuralKey(): string
    {
        return `map:{${[...this.entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${JSON.stringify(k)}:${v.StructuralKey()}`).join(',')}}`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new MapLiteral(new Map([...this.entries].map(([k, e]) => [k, e.Rewrite(replacer)] as [string, Expression])));
    }

    public DefaultName(): string
    {
        return MapLiteral.Label;
    }

    public CollectVariables(into: Set<string>): void
    {
        for (const e of this.entries.values()) e.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        for (const e of this.entries.values()) if (e.ContainsAggregate()) return true;
        return false;
    }
}

export class IndexAccess extends Expression
{
    private static readonly Label = 'index';

    constructor(private readonly target: Expression, private readonly index: Expression)
    {
        super();
    }

    public get Target(): Expression
    {
        return this.target;
    }

    public get Index(): Expression
    {
        return this.index;
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const t = this.target.Evaluate(ctx);
        const i = this.index.Evaluate(ctx);
        if (!(i instanceof ScalarValue)) return NullValue.Instance;
        const position = ScalarSemantics.AsInteger(i.Value);
        if (t instanceof ListValue && position !== undefined)
        {
            return t.Items[Number(position)] ?? NullValue.Instance;
        }
        if (t instanceof MapValue && typeof i.Value === 'string') return t.Get(i.Value) ?? NullValue.Instance;
        return NullValue.Instance;
    }

    public StructuralKey(): string
    {
        return `index:(${this.target.StructuralKey()},${this.index.StructuralKey()})`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new IndexAccess(this.target.Rewrite(replacer), this.index.Rewrite(replacer));
    }

    public DefaultName(): string
    {
        return IndexAccess.Label;
    }

    public CollectVariables(into: Set<string>): void
    {
        this.target.CollectVariables(into);
        this.index.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        return this.target.ContainsAggregate() || this.index.ContainsAggregate();
    }
}

export class FunctionCall extends Expression
{
    private static readonly AggregateOutside = 'aggregate function outside a projection: ';
    private static readonly UnknownFunction = 'unknown function: ';

    constructor(public readonly Name: string, public readonly Args: readonly Expression[], public readonly Distinct: boolean, public readonly Star: boolean)
    {
        super();
    }

    public Evaluate(ctx: EvalContext): CypherValue
    {
        const lower = this.Name.toLowerCase();
        if (FunctionRegistry.IsAggregate(lower)) throw new CypherSemanticError(`${FunctionCall.AggregateOutside}${this.Name}`);
        const fn = FunctionRegistry.Scalar(lower);
        if (fn === undefined) throw new CypherSemanticError(`${FunctionCall.UnknownFunction}${this.Name}`);
        return fn.Invoke(this.Args.map((a) => a.Evaluate(ctx)));
    }

    public StructuralKey(): string
    {
        return `fn:${JSON.stringify(this.Name.toLowerCase())}:${this.Distinct}:${this.Star}:[${this.Args.map((a) => a.StructuralKey()).join(',')}]`;
    }

    public Rewrite(replacer: (e: Expression) => Expression | undefined): Expression
    {
        return replacer(this) ?? new FunctionCall(this.Name, this.Args.map((a) => a.Rewrite(replacer)), this.Distinct, this.Star);
    }

    public DefaultName(): string
    {
        return this.Name;
    }

    public CollectVariables(into: Set<string>): void
    {
        for (const a of this.Args) a.CollectVariables(into);
    }

    public override ContainsAggregate(): boolean
    {
        return FunctionRegistry.IsAggregate(this.Name.toLowerCase()) || this.Args.some((a) => a.ContainsAggregate());
    }
}
