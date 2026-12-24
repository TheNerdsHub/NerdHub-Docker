// Appended to catalog.js in a separate disposable stack. Model a prior run
// with many offers. The refresh projection should skip the old offer arrays.
catalog.setProfilingLevel(0);
catalog.games.updateMany({ appid: { $gte: 500000 } }, { $set: {
  usPrices: { checkedAt: date, stale: false, offers: Array.from({ length: 8 }, (_, i) => ({
    store: { name: 'Fixture shop ' + i, url: 'https://example.org/fixture/' + i, priority: 200 + i },
    price: { currency: 'USD', initial: NumberDecimal('2500'), final: NumberDecimal('1900'),
      initialFormatted: '$25.00', finalFormatted: '$19.00', discountPercent: 24 },
  })) },
} });
