// Health and armor, Quake 3 rules: 100 standard, 200 max (bonus items only), armor up to 200
// absorbing 2/3 of incoming damage. No decay over time. Damage only comes from weapons, enemies
// and world hazards: no fall damage, no impact damage.

export const HEALTH_RULES = {
  start: 100,
  standardMax: 100,
  max: 200,
  armorMax: 200,
  /** Fraction of damage armor absorbs (Q3: 0.66). */
  armorProtection: 2 / 3,
  /** Damage you take from your own splash is scaled by this (Q3 uses 0.5). Knockback is not. */
  selfDamageScale: 0.25,
};

/** Share armor absorption across player and creature damage, including fractional hits. */
export function absorbedDamage(amount: number, armor: number) {
  return Math.min(amount, armor, Math.ceil(amount * HEALTH_RULES.armorProtection));
}

export class Health {
  hp = HEALTH_RULES.start;
  armor = 0;

  get dead() {
    return this.hp <= 0;
  }

  reset() {
    this.hp = HEALTH_RULES.start;
    this.armor = 0;
  }

  /** Apply damage through armor. Returns how much came off health and armor. */
  damage(amount: number) {
    const saved = absorbedDamage(amount, this.armor);
    const taken = amount - saved;
    this.armor -= saved;
    this.hp -= taken;
    return { taken, saved };
  }

  /** Heal up to `cap` (100 for normal health, 200 for bonus items). False if already at the cap. */
  heal(amount: number, cap: number) {
    if (this.hp >= cap) return false;
    this.hp = Math.min(this.hp + amount, cap);
    return true;
  }

  addArmor(amount: number) {
    if (this.armor >= HEALTH_RULES.armorMax) return false;
    this.armor = Math.min(this.armor + amount, HEALTH_RULES.armorMax);
    return true;
  }
}
