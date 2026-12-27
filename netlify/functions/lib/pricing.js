// ============================================================
// SHARED LIB: pricing.js
// Fonte única de verdade para preços por país/moeda.
// DEFAULT = Tier A (US price) — falha pro preço cheio, nunca pro mais barato.
// ============================================================

const ZERO_DECIMAL = new Set(['jpy', 'krw', 'vnd', 'clp', 'bif', 'gnf', 'mga', 'pyg', 'rwf', 'ugx', 'xaf', 'xof']);

// Mínimo cobrável no Stripe em unidade mínima (evita erro amount_too_small)
const MIN_STRIPE_AMOUNT = {
  usd: 50, cad: 50, aud: 50, nzd: 50, eur: 50, gbp: 30, chf: 50, sgd: 50,
  brl: 50, mxn: 1000, nok: 300, dkk: 250, sek: 300, jpy: 50, ils: 200,
  pln: 200, czk: 1500, krw: 50, sar: 200, huf: 17500, ars: 10000,
  cop: 200000, pen: 200, clp: 500, uyu: 2000, zar: 1000, inr: 5000,
  php: 2500, ngn: 10000, idr: 750000, vnd: 15000, egp: 2500, kes: 6500,
};

const PRICING = {
  // ── TIER A ($27/$37/$47) ──────────────────────────────────
  US: { currency: 'usd', symbol: '$',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  CA: { currency: 'cad', symbol: 'CA$',  plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  AU: { currency: 'aud', symbol: 'A$',   plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  NZ: { currency: 'nzd', symbol: 'NZ$',  plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  AE: { currency: 'usd', symbol: '$',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  QA: { currency: 'usd', symbol: '$',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  KW: { currency: 'usd', symbol: '$',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  BH: { currency: 'usd', symbol: '$',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  OM: { currency: 'usd', symbol: '$',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  // EUR Tier A
  FR: { currency: 'eur', symbol: '€',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  DE: { currency: 'eur', symbol: '€',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  NL: { currency: 'eur', symbol: '€',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  BE: { currency: 'eur', symbol: '€',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  AT: { currency: 'eur', symbol: '€',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  IE: { currency: 'eur', symbol: '€',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  FI: { currency: 'eur', symbol: '€',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  LU: { currency: 'eur', symbol: '€',    plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  // Moeda local Tier A
  CH: { currency: 'chf', symbol: 'CHF',  plans: { starter: 2700,    classic: 3700,    premium: 4700    }, bump: 700    },
  NO: { currency: 'nok', symbol: 'kr',   plans: { starter: 29700,   classic: 39700,   premium: 49700   }, bump: 4700   },
  DK: { currency: 'dkk', symbol: 'kr',   plans: { starter: 19700,   classic: 29700,   premium: 39700   }, bump: 2700   },
  SE: { currency: 'sek', symbol: 'kr',   plans: { starter: 29700,   classic: 39700,   premium: 49700   }, bump: 4700   },
  JP: { currency: 'jpy', symbol: '¥',    plans: { starter: 3997,    classic: 5997,    premium: 7497    }, bump: 597    },
  SG: { currency: 'sgd', symbol: 'S$',   plans: { starter: 3700,    classic: 4700,    premium: 6700    }, bump: 700    },
  IL: { currency: 'ils', symbol: '₪',    plans: { starter: 9700,    classic: 13700,   premium: 17700   }, bump: 1700   },

  // ── TIER B ($17/$27/$37) ──────────────────────────────────
  GB: { currency: 'gbp', symbol: '£',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  ES: { currency: 'eur', symbol: '€',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  IT: { currency: 'eur', symbol: '€',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  PT: { currency: 'eur', symbol: '€',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  GR: { currency: 'eur', symbol: '€',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  SK: { currency: 'eur', symbol: '€',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  SI: { currency: 'eur', symbol: '€',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  EE: { currency: 'eur', symbol: '€',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  LV: { currency: 'eur', symbol: '€',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  LT: { currency: 'eur', symbol: '€',    plans: { starter: 1700,    classic: 2700,    premium: 3700    }, bump: 700    },
  PL: { currency: 'pln', symbol: 'zł',   plans: { starter: 6700,    classic: 10700,   premium: 14700   }, bump: 1700   },
  CZ: { currency: 'czk', symbol: 'Kč',   plans: { starter: 39700,   classic: 62700,   premium: 85700   }, bump: 8700   },
  KR: { currency: 'krw', symbol: '₩',    plans: { starter: 23997,   classic: 36997,   premium: 50997   }, bump: 3997   },
  SA: { currency: 'sar', symbol: 'SR',   plans: { starter: 6700,    classic: 9700,    premium: 13700   }, bump: 1700   },
  HU: { currency: 'huf', symbol: 'Ft',   plans: { starter: 649700,  classic: 999700,  premium: 1329700 }, bump: 99700  },

  // ── PREÇOS DEDICADOS ──────────────────────────────────────
  MX: { currency: 'mxn', symbol: '$',    plans: { starter: 34900,   classic: 54900,   premium: 74900   }, bump: 13900  },
  BR: { currency: 'brl', symbol: 'R$',   plans: { starter: 8700,    classic: 11700,   premium: 14700   }, bump: 1700   },
  AR: { currency: 'ars', symbol: 'AR$',  plans: { starter: 1799700, classic: 2499700, premium: 3199700 }, bump: 399700 },
  CO: { currency: 'cop', symbol: 'COP$', plans: { starter: 5999700, classic: 7999700, premium: 9999700 }, bump: 1999700},
  PE: { currency: 'pen', symbol: 'S/',   plans: { starter: 6700,    classic: 8700,    premium: 10700   }, bump: 1700   },
  CL: { currency: 'clp', symbol: '$',    plans: { starter: 15997,   classic: 21997,   premium: 27997   }, bump: 3997   },
  UY: { currency: 'uyu', symbol: '$U',   plans: { starter: 79700,   classic: 99700,   premium: 119700  }, bump: 19700  },
  ZA: { currency: 'zar', symbol: 'R',    plans: { starter: 28700,   classic: 32700,   premium: 39700   }, bump: 6700   },

  // ── TIER C ($7/$17/$27) ───────────────────────────────────
  IN: { currency: 'inr', symbol: '₹',    plans: { starter: 59700,   classic: 139700,  premium: 229700  }, bump: 9700   },
  PH: { currency: 'php', symbol: '₱',    plans: { starter: 39700,   classic: 94700,   premium: 149700  }, bump: 6700   },
  NG: { currency: 'ngn', symbol: '₦',    plans: { starter: 1099700, classic: 2699700, premium: 4299700 }, bump: 199700 },
  ID: { currency: 'idr', symbol: 'Rp',   plans: { starter: 10999700,classic: 26999700,premium: 42999700}, bump: 1799700},
  VN: { currency: 'vnd', symbol: '₫',    plans: { starter: 174997,  classic: 424997,  premium: 674997  }, bump: 49997  },
  EG: { currency: 'egp', symbol: 'E£',   plans: { starter: 34700,   classic: 83700,   premium: 132700  }, bump: 5700   },
  KE: { currency: 'kes', symbol: 'KSh',  plans: { starter: 89700,   classic: 219700,  premium: 349700  }, bump: 14700  },
  PK: { currency: 'usd', symbol: '$',    plans: { starter: 700,     classic: 1700,    premium: 2700    }, bump: 300    },
  BD: { currency: 'usd', symbol: '$',    plans: { starter: 700,     classic: 1700,    premium: 2700    }, bump: 300    },
  MA: { currency: 'usd', symbol: '$',    plans: { starter: 700,     classic: 1700,    premium: 2700    }, bump: 300    },

  DEFAULT: { currency: 'usd', symbol: '$', plans: { starter: 2700, classic: 3700, premium: 4700 }, bump: 700 },
};

function resolveCountry(headers = {}, bodyCountry = '', bodyTimezone = '') {
  let country = (
    headers['x-country'] ||
    headers['x-nf-country'] ||
    headers['cf-ipcountry'] ||
    headers['x-vercel-ip-country'] ||
    bodyCountry ||
    ''
  ).toUpperCase();

  if (!country && bodyTimezone) {
    if (bodyTimezone.includes('London')) country = 'GB';
    else if (bodyTimezone.includes('Mexico')) country = 'MX';
    else if (bodyTimezone.includes('Paris') || bodyTimezone.includes('Berlin') || bodyTimezone.includes('Madrid') || bodyTimezone.includes('Rome')) country = 'FR';
    else if (bodyTimezone.includes('Sao_Paulo')) country = 'BR';
    else if (bodyTimezone.includes('Tokyo')) country = 'JP';
    else if (bodyTimezone.includes('Toronto') || bodyTimezone.includes('Vancouver')) country = 'CA';
    else if (bodyTimezone.includes('Sydney') || bodyTimezone.includes('Melbourne')) country = 'AU';
  }

  return country || 'US';
}

function getPricingForCountry(country) {
  return PRICING[(country || '').toUpperCase()] || PRICING.DEFAULT;
}

function isZeroDecimal(currency) {
  return ZERO_DECIMAL.has((currency || '').toLowerCase());
}

function toDisplay(stripeAmount, currency) {
  return isZeroDecimal(currency) ? stripeAmount : Number((stripeAmount / 100).toFixed(2));
}

function minStripeAmount(currency) {
  return MIN_STRIPE_AMOUNT[(currency || '').toLowerCase()] || 50;
}

module.exports = {
  ZERO_DECIMAL,
  PRICING,
  resolveCountry,
  getPricingForCountry,
  isZeroDecimal,
  toDisplay,
  minStripeAmount,
};
