import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BooleanOp } from '../CypherEnums.js';
import { CypherParser } from '../CypherParser.js';
import { MatchClause } from '../CypherQueryModel.js';
import { BooleanExpression, PatternPredicate } from '../Expression.js';
import { CypherFixture } from './CypherFixture.js';

/** Thing { rank } -next-> Thing: a chain A -next-> B -next-> C (A a root, C a leaf). */
class PatternFixture
{
    public static Open(): Promise<CypherFixture>
    {
        const F = CypherFixture;
        return F.Open(
            [F.Concept('Thing', [F.Int('rank'), F.Rel('next', ['Thing'])])],
            [
                F.Node('A', 'Thing', { rank: 1n }, [['next', 'B']]),
                F.Node('B', 'Thing', { rank: 2n }, [['next', 'C']]),
                F.Node('C', 'Thing', { rank: 3n }),
            ]);
    }

    /** The `n` column of a read, as sorted public ids. */
    public static async Ids(fx: CypherFixture, query: string): Promise<unknown[]>
    {
        return (await fx.Column(query, 'n')).sort();
    }
}

describe('pattern predicates', () =>
{
    test('a NOT ()-->(n) predicate parses as a negated pattern predicate', () =>
    {
        const model = new CypherParser('MATCH (n) WHERE NOT ()-->(n) RETURN n').Parse();
        const match = model.Parts[0]!.Reading[0];
        assert.ok(match instanceof MatchClause);
        const predicate = match.Where!.Predicate;
        assert.ok(predicate instanceof BooleanExpression);
        assert.equal(predicate.Op, BooleanOp.Not);
        assert.ok(predicate.Operands[0] instanceof PatternPredicate);
    });

    test('NOT ()-->(n) returns the roots (no incoming edge)', async () =>
    {
        const fx = await PatternFixture.Open();
        try
        {
            assert.deepEqual(await PatternFixture.Ids(fx, 'MATCH (n) WHERE NOT ()-->(n) RETURN n'), ['A']);
        }
        finally
        {
            await fx.dispose();
        }
    });

    test('()-->(n) returns the nodes with an incoming edge', async () =>
    {
        const fx = await PatternFixture.Open();
        try
        {
            assert.deepEqual(await PatternFixture.Ids(fx, 'MATCH (n) WHERE ()-->(n) RETURN n'), ['B', 'C']);
        }
        finally
        {
            await fx.dispose();
        }
    });

    test('NOT (n)-->() returns the leaves (no outgoing edge)', async () =>
    {
        const fx = await PatternFixture.Open();
        try
        {
            assert.deepEqual(await PatternFixture.Ids(fx, 'MATCH (n) WHERE NOT (n)-->() RETURN n'), ['C']);
        }
        finally
        {
            await fx.dispose();
        }
    });

    test('a typed relationship pattern predicate resolves the type', async () =>
    {
        const fx = await PatternFixture.Open();
        try
        {
            assert.deepEqual(await PatternFixture.Ids(fx, 'MATCH (n) WHERE NOT ()-[:next]->(n) RETURN n'), ['A']);
        }
        finally
        {
            await fx.dispose();
        }
    });

    test('two pattern predicates under AND each lift independently', async () =>
    {
        const fx = await PatternFixture.Open();
        try
        {
            assert.deepEqual(await PatternFixture.Ids(fx, 'MATCH (n) WHERE ()-->(n) AND (n)-->() RETURN n'), ['B']);
        }
        finally
        {
            await fx.dispose();
        }
    });

    test('a grouped scalar expression in WHERE is not mistaken for a pattern', async () =>
    {
        const fx = await PatternFixture.Open();
        try
        {
            assert.deepEqual(await PatternFixture.Ids(fx, 'MATCH (n) WHERE (n.rank) >= 2 RETURN n'), ['B', 'C']);
        }
        finally
        {
            await fx.dispose();
        }
    });
});
