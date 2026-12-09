// Money math shared by the editor and the share page. All amounts are integer cents.
(function (root) {
  const parseNumber = (value) => {
    const numeric = Number.parseFloat(String(value ?? "").replace(/[^0-9.-]/g, ""));
    return Number.isFinite(numeric) ? numeric : 0;
  };

  const toCents = (value) => Math.round(parseNumber(value) * 100);

  // Splits an amount into `count` parts that differ by at most a cent and add up exactly.
  const splitCents = (total, count) => {
    const base = Math.floor(total / count);
    const extra = total - base * count;
    return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
  };

  // Largest-remainder allocation: the shares always add up to `total`.
  const allocate = (total, weights) => {
    const sum = weights.reduce((a, b) => a + b, 0);
    if (!sum) return weights.map(() => 0);
    const raw = weights.map((w) => (total * w) / sum);
    const shares = raw.map(Math.floor);
    let left = total - shares.reduce((a, b) => a + b, 0);
    raw
      .map((value, index) => ({ index, fraction: value - shares[index] }))
      .sort((a, b) => b.fraction - a.fraction || a.index - b.index)
      .forEach(({ index }) => {
        if (left > 0) {
          shares[index] += 1;
          left -= 1;
        }
      });
    return shares;
  };

  const compute = (state) => {
    const { bill } = state;
    const toGroup = (id, name, items) => {
      const rows = items.map((item) => ({ name: item.name, cents: toCents(item.price), share: item.share }));
      return { id, name, items: rows, subtotal: rows.reduce((total, row) => total + row.cents, 0) };
    };

    const people = state.people.map((p) => toGroup(p.id, p.name, p.items));
    const unassigned = toGroup(null, "Unassigned", state.unassigned);
    // The unassigned bucket is last, so it can carry its own part of tax, tip and fees.
    const groups = [...people, unassigned];
    const subtotals = groups.map((g) => g.subtotal);
    const subtotal = subtotals.reduce((a, b) => a + b, 0);

    const charge = (value, mode) =>
      mode === "percent" ? Math.round((subtotal * parseNumber(value)) / 100) : toCents(value);

    const tax = charge(bill.tax, bill.taxMode);
    const tip = charge(bill.tip, bill.tipMode);
    const fee = toCents(bill.fee);

    const assign = (key, amount, weights) => {
      const shares = allocate(amount, weights);
      // Nothing to weigh by (e.g. tax entered before any items): leave it unassigned.
      if (!weights.some(Boolean)) shares[shares.length - 1] = amount;
      groups.forEach((group, i) => (group[key] = shares[i]));
    };

    assign("taxShare", tax, subtotals);
    assign("tipShare", tip, subtotals);
    assign(
      "feeShare",
      fee,
      bill.feeAllocation === "even" ? groups.map((g) => (g === unassigned ? 0 : 1)) : subtotals
    );
    groups.forEach((g) => (g.total = g.subtotal + g.taxShare + g.tipShare + g.feeShare));

    const actualTotal = String(bill.actualTotal ?? "").trim() ? toCents(bill.actualTotal) : null;

    return { subtotal, tax, tip, fee, total: subtotal + tax + tip + fee, actualTotal, people, unassigned };
  };

  const api = { parseNumber, toCents, splitCents, allocate, compute };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BillCalc = api;
})(this);
