import fc from 'fast-check';

type Pred<T> = (v: T) => boolean;

/**
 * Wraps an arbitrary so that shrinking always tries `target` first.
 * Useful when the most "natural" value to generate (e.g. a single space
 * between tokens) isn't the simplest one (e.g. no space at all).
 */
class PreferArbitrary<T> extends fc.Arbitrary<T> {
  private inner: fc.Arbitrary<T>;
  private target: T;

  constructor(inner: fc.Arbitrary<T>, target: T) {
    super();
    this.inner = inner;
    this.target = target;
  }

  generate(mrng: fc.Random, biasFactor: number | undefined): fc.Value<T> {
    const v = this.inner.generate(mrng, biasFactor);
    return new fc.Value(v.value, {inner: v.context});
  }

  canShrinkWithoutContext(value: unknown): value is T {
    return value === this.target || this.inner.canShrinkWithoutContext(value);
  }

  shrink(value: T, context: unknown): fc.Stream<fc.Value<T>> {
    const ctx = context as {inner?: unknown; isTarget?: boolean} | undefined;
    if (ctx?.isTarget || value === this.target) return fc.Stream.nil();
    const head = fc.Stream.of(new fc.Value(this.target, {isTarget: true}));
    const rest = this.inner
      .shrink(value, ctx?.inner)
      .map(v => new fc.Value(v.value, {inner: v.context}));
    return head.join(rest);
  }
}

export function preferShrinkingTo<T>(arb: fc.Arbitrary<T>, target: T): fc.Arbitrary<T> {
  return new PreferArbitrary(arb, target);
}

/**
 * Like `arb.filter(pred)`, but gives up after `maxAttempts` during generation
 * rather than looping forever. What happens then depends on `onGiveUp`:
 * - 'keep': return the last (non-matching) value anyway
 * - 'throw': throw an error with the given message
 *
 * Shrinking only ever produces values that satisfy `pred`.
 */
class BoundedFilterArbitrary<T> extends fc.Arbitrary<T> {
  private inner: fc.Arbitrary<T>;
  private pred: Pred<T>;
  private maxAttempts: number;
  private onGiveUp: 'keep' | (() => never);

  constructor(
    inner: fc.Arbitrary<T>,
    pred: Pred<T>,
    maxAttempts: number,
    onGiveUp: 'keep' | (() => never)
  ) {
    super();
    this.inner = inner;
    this.pred = pred;
    this.maxAttempts = maxAttempts;
    this.onGiveUp = onGiveUp;
  }

  generate(mrng: fc.Random, biasFactor: number | undefined): fc.Value<T> {
    let v: fc.Value<T> | undefined;
    for (let i = 0; i < this.maxAttempts; i++) {
      v = this.inner.generate(mrng, biasFactor);
      if (this.pred(v.value)) return v;
    }
    if (this.onGiveUp === 'keep') return v!;
    return this.onGiveUp();
  }

  canShrinkWithoutContext(value: unknown): value is T {
    return this.inner.canShrinkWithoutContext(value) && this.pred(value);
  }

  shrink(value: T, context: unknown): fc.Stream<fc.Value<T>> {
    return this.inner.shrink(value, context).filter(v => this.pred(v.value));
  }
}

export function boundedFilter<T>(
  arb: fc.Arbitrary<T>,
  pred: Pred<T>,
  maxAttempts: number,
  onGiveUp: 'keep' | (() => never) = 'keep'
): fc.Arbitrary<T> {
  return new BoundedFilterArbitrary(arb, pred, maxAttempts, onGiveUp);
}

/**
 * An arbitrary whose definition is computed on first use. Lets us build
 * (finite, but potentially large) recursive families of arbitraries lazily.
 */
class LazyArbitrary<T> extends fc.Arbitrary<T> {
  private thunk: () => fc.Arbitrary<T>;
  private _underlying: fc.Arbitrary<T> | undefined;

  constructor(thunk: () => fc.Arbitrary<T>) {
    super();
    this.thunk = thunk;
  }

  private get underlying(): fc.Arbitrary<T> {
    return (this._underlying ??= this.thunk());
  }

  generate(mrng: fc.Random, biasFactor: number | undefined): fc.Value<T> {
    return this.underlying.generate(mrng, biasFactor);
  }

  canShrinkWithoutContext(value: unknown): value is T {
    return this.underlying.canShrinkWithoutContext(value);
  }

  shrink(value: T, context: unknown): fc.Stream<fc.Value<T>> {
    return this.underlying.shrink(value, context);
  }
}

export function lazy<T>(thunk: () => fc.Arbitrary<T>): fc.Arbitrary<T> {
  return new LazyArbitrary(thunk);
}
