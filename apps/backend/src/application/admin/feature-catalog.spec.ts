import { SubscriptionTier } from '@prisma/client'
import {
  FEATURE_KEYS,
  FEATURE_LABELS,
  PLAN_FEATURES,
  calcolaDeltaModuli,
  effectiveFeatures,
  isFeatureKey,
} from './feature-catalog'

describe('feature-catalog: pese', () => {
  it('pese nel piano PROFESSIONAL, non in TRIAL', () => {
    expect(PLAN_FEATURES[SubscriptionTier.PROFESSIONAL]).toContain('pese')
    expect(PLAN_FEATURES[SubscriptionTier.TRIAL]).not.toContain('pese')
    expect(PLAN_FEATURES[SubscriptionTier.ENTERPRISE]).toContain('pese')
  })

  it('è una chiave valida con etichetta in italiano', () => {
    expect(FEATURE_KEYS).toContain('pese')
    expect(isFeatureKey('pese')).toBe(true)
    expect(FEATURE_LABELS.pese).toBe('Pese')
  })

  it('un tenant TRIAL non la riceve, uno PROFESSIONAL sì', () => {
    expect(effectiveFeatures({ subscriptionTier: SubscriptionTier.TRIAL })).not.toContain('pese')
    expect(effectiveFeatures({ subscriptionTier: SubscriptionTier.PROFESSIONAL })).toContain('pese')
  })
})

describe('effectiveFeatures: moduli aggiunti e tolti', () => {
  const T = SubscriptionTier.TRIAL

  it('un modulo del piano tolto è assente', () => {
    const f = effectiveFeatures({ subscriptionTier: T, featureTolte: ['cer'] })
    expect(f).not.toContain('cer')
    expect(f).toContain('fir')
  })

  it('un modulo aggiunto è presente', () => {
    const f = effectiveFeatures({ subscriptionTier: T, featureFlags: ['esg'] })
    expect(f).toContain('esg')
  })

  it('un modulo nuovo del piano arriva anche a chi ha tolto altri moduli', () => {
    const f = effectiveFeatures({
      subscriptionTier: SubscriptionTier.PROFESSIONAL,
      featureFlags: [],
      featureTolte: ['esg'],
    })
    expect(f).toContain('pese')
    expect(f).not.toContain('esg')
  })

  it('un modulo tolto prevale su uno aggiunto', () => {
    const f = effectiveFeatures({
      subscriptionTier: T,
      featureFlags: ['esg'],
      featureTolte: ['esg'],
    })
    expect(f).not.toContain('esg')
  })

  it('con entrambe le colonne null restano solo i moduli del piano', () => {
    const f = effectiveFeatures({ subscriptionTier: T, featureFlags: null, featureTolte: null })
    expect([...f].sort()).toEqual([...PLAN_FEATURES[T]].sort())
  })
})

describe('calcolaDeltaModuli', () => {
  it('aggiunti = selezione - piano, tolti = piano - selezione', () => {
    const d = calcolaDeltaModuli(SubscriptionTier.TRIAL, ['fir', 'esg'])
    expect(d.aggiunti).toEqual(['esg'])
    expect([...d.tolti].sort()).toEqual(['anagrafiche', 'cer', 'registro'])
  })

  it('selezione vuota = tutto il piano tolto', () => {
    const d = calcolaDeltaModuli(SubscriptionTier.TRIAL, [])
    expect(d.aggiunti).toEqual([])
    expect(d.tolti.length).toBe(PLAN_FEATURES[SubscriptionTier.TRIAL].length)
  })
})

describe('feature-catalog: ritiri', () => {
  it('ritiri nel piano PROFESSIONAL e ENTERPRISE, non in TRIAL', () => {
    expect(PLAN_FEATURES[SubscriptionTier.PROFESSIONAL]).toContain('ritiri')
    expect(PLAN_FEATURES[SubscriptionTier.ENTERPRISE]).toContain('ritiri')
    expect(PLAN_FEATURES[SubscriptionTier.TRIAL]).not.toContain('ritiri')
  })

  it('è una chiave valida con etichetta in italiano', () => {
    expect(FEATURE_KEYS).toContain('ritiri')
    expect(isFeatureKey('ritiri')).toBe(true)
    expect(FEATURE_LABELS.ritiri).toBe('Ritiri programmati')
  })

  it('un tenant TRIAL non la riceve, uno PROFESSIONAL sì, e si può togliere', () => {
    expect(effectiveFeatures({ subscriptionTier: SubscriptionTier.TRIAL })).not.toContain('ritiri')
    expect(effectiveFeatures({ subscriptionTier: SubscriptionTier.PROFESSIONAL })).toContain(
      'ritiri'
    )
    expect(
      effectiveFeatures({
        subscriptionTier: SubscriptionTier.PROFESSIONAL,
        featureTolte: ['ritiri'],
      })
    ).not.toContain('ritiri')
  })
})

describe('feature-catalog: comunicazioni', () => {
  it('il modulo comunicazioni e solo in ENTERPRISE e si aggiunge ai piani via featureFlags', () => {
    expect(FEATURE_KEYS).toContain('comunicazioni')
    expect(PLAN_FEATURES[SubscriptionTier.ENTERPRISE]).toContain('comunicazioni')
    expect(PLAN_FEATURES[SubscriptionTier.PROFESSIONAL]).not.toContain('comunicazioni')
    expect(PLAN_FEATURES[SubscriptionTier.TRIAL]).not.toContain('comunicazioni')
    expect(
      effectiveFeatures({
        subscriptionTier: SubscriptionTier.PROFESSIONAL,
        featureFlags: ['comunicazioni'],
      })
    ).toContain('comunicazioni')
  })
})

describe('feature-catalog: campo', () => {
  it('il modulo campo e solo in ENTERPRISE e si aggiunge ai piani via featureFlags', () => {
    expect(FEATURE_KEYS).toContain('campo')
    expect(isFeatureKey('campo')).toBe(true)
    expect(FEATURE_LABELS.campo).toBe('App campo per gli autisti')
    expect(PLAN_FEATURES[SubscriptionTier.ENTERPRISE]).toContain('campo')
    expect(PLAN_FEATURES[SubscriptionTier.PROFESSIONAL]).not.toContain('campo')
    expect(PLAN_FEATURES[SubscriptionTier.TRIAL]).not.toContain('campo')
    expect(
      effectiveFeatures({
        subscriptionTier: SubscriptionTier.PROFESSIONAL,
        featureFlags: ['campo'],
      })
    ).toContain('campo')
  })
})

describe('feature-catalog: sdi', () => {
  it('il modulo sdi e solo in ENTERPRISE e si aggiunge ai piani via featureFlags', () => {
    expect(FEATURE_KEYS).toContain('sdi')
    expect(PLAN_FEATURES[SubscriptionTier.ENTERPRISE]).toContain('sdi')
    expect(PLAN_FEATURES[SubscriptionTier.PROFESSIONAL]).not.toContain('sdi')
    expect(PLAN_FEATURES[SubscriptionTier.TRIAL]).not.toContain('sdi')
    expect(
      effectiveFeatures({
        subscriptionTier: SubscriptionTier.PROFESSIONAL,
        featureFlags: ['sdi'],
      })
    ).toContain('sdi')
  })
})

describe('feature-catalog: conservazione', () => {
  it('il modulo conservazione ha la sua etichetta ed e un modulo AGGIUNTIVO A PAGAMENTO: in nessun piano, nemmeno ENTERPRISE', () => {
    expect(FEATURE_KEYS).toContain('conservazione')
    expect(isFeatureKey('conservazione')).toBe(true)
    expect(FEATURE_LABELS.conservazione).toBe(
      'Conservazione a norma (tramite conservatore del cliente)'
    )
    for (const piano of Object.values(SubscriptionTier)) {
      expect(PLAN_FEATURES[piano]).not.toContain('conservazione')
    }
    // Il resto del catalogo resta tutto in ENTERPRISE.
    expect(PLAN_FEATURES[SubscriptionTier.ENTERPRISE]).toEqual(
      FEATURE_KEYS.filter(k => k !== 'conservazione')
    )
  })

  it('un tenant ENTERPRISE senza il flag non ha la conservazione; con il flag in featureFlags si', () => {
    expect(effectiveFeatures({ subscriptionTier: SubscriptionTier.ENTERPRISE })).not.toContain(
      'conservazione'
    )
    expect(
      effectiveFeatures({
        subscriptionTier: SubscriptionTier.ENTERPRISE,
        featureFlags: ['pese'],
      })
    ).not.toContain('conservazione')
    for (const piano of Object.values(SubscriptionTier)) {
      expect(
        effectiveFeatures({ subscriptionTier: piano, featureFlags: ['conservazione'] })
      ).toContain('conservazione')
    }
    // «tolta» prevale anche sul flag aggiunto.
    expect(
      effectiveFeatures({
        subscriptionTier: SubscriptionTier.ENTERPRISE,
        featureFlags: ['conservazione'],
        featureTolte: ['conservazione'],
      })
    ).not.toContain('conservazione')
  })

  it('calcolaDeltaModuli: scegliere la conservazione su ENTERPRISE la aggiunge al delta', () => {
    expect(
      calcolaDeltaModuli(SubscriptionTier.ENTERPRISE, [
        ...PLAN_FEATURES[SubscriptionTier.ENTERPRISE],
        'conservazione',
      ])
    ).toEqual({ aggiunti: ['conservazione'], tolti: [] })
  })
})
