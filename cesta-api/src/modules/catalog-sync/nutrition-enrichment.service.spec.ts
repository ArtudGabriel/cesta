import { mapOffToNutrition, offNumber } from './nutrition-enrichment.service';

describe('offNumber (S273 D11 ADR 0088)', () => {
  it('number finito → mesmo', () => {
    expect(offNumber(12.5)).toBe(12.5);
    expect(offNumber(0)).toBe(0);
  });
  it('number não-finito → null', () => {
    expect(offNumber(Number.NaN)).toBeNull();
    expect(offNumber(Number.POSITIVE_INFINITY)).toBeNull();
  });
  it('string numérica → number', () => {
    expect(offNumber('12.5')).toBe(12.5);
    expect(offNumber('0.3')).toBe(0.3);
  });
  it('string vazia → null', () => {
    expect(offNumber('')).toBeNull();
  });
  it('string não-numérica → null', () => {
    expect(offNumber('abc')).toBeNull();
  });
  it('null / undefined → null', () => {
    expect(offNumber(null)).toBeNull();
    expect(offNumber(undefined)).toBeNull();
  });
});

describe('mapOffToNutrition (S273 D11 ADR 0088)', () => {
  it('nutriments null → null', () => {
    expect(mapOffToNutrition(null)).toBeNull();
    expect(mapOffToNutrition(undefined)).toBeNull();
  });

  it('todos vazios → null (sem info útil)', () => {
    expect(
      mapOffToNutrition({
        'energy-kcal_100g': '',
        proteins_100g: null,
        fat_100g: undefined as unknown as number,
      }),
    ).toBeNull();
  });

  it('subset válido → objeto com nulls nos campos faltantes', () => {
    expect(
      mapOffToNutrition({
        'energy-kcal_100g': 250,
        proteins_100g: '3.5',
        carbohydrates_100g: 10,
        sugars_100g: null,
        fat_100g: 5.2,
        'saturated-fat_100g': '',
        fiber_100g: 1.1,
        salt_100g: 0.4,
      }),
    ).toEqual({
      calories: 250,
      protein: 3.5,
      carbs: 10,
      sugar: null,
      fat: 5.2,
      saturatedFat: null,
      fiber: 1.1,
      salt: 0.4,
    });
  });

  it('conversão string → number preserva decimais', () => {
    expect(
      mapOffToNutrition({
        'energy-kcal_100g': '389',
        proteins_100g: '0.3',
        salt_100g: '0.01',
      }),
    ).toMatchObject({ calories: 389, protein: 0.3, salt: 0.01 });
  });
});
