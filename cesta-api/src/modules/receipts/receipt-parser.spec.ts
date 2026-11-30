/**
 * Sprint 247 (#16 Boss QA iPhone WebKit prod 2026-11-28).
 *
 * Cobre as regex refinadas em `receipt-parser.ts` contra padrões reais
 * observados em notas Mercadona/DIA/Froiz. Froiz imprime "TOTAL" com
 * espaçamento solto e data com espaços entre dd mm yyyy — padrões que
 * o regex antigo não capturava.
 */
import { parseReceipt } from './receipt-parser';

describe('parseReceipt — Sprint 247 Froiz/Mercadona/DIA fixtures', () => {
  it('Mercadona layout canônico extrai total + data + supermarket', () => {
    const raw = [
      'MERCADONA S.A.',
      'C/ GRAN VIA 35',
      '24/11/2026 12:34',
      'LECHE ENTERA 1L         1,09',
      'HUEVOS DOCENA L         2,15',
      'SUBTOTAL                3,24',
      'TOTAL                   3,24 €',
      'TARJETA                 3,24',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.supermarketSlug).toBe('mercadona');
    expect(parsed.total).toBe(3.24);
    expect(parsed.purchaseDate?.toISOString().slice(0, 10)).toBe('2026-11-24');
    // 2 items: linhas não-TOTAL/SUBTOTAL com preço final.
    expect(parsed.items.length).toBeGreaterThanOrEqual(2);
  });

  it('Froiz layout — data com pontos + "TOTAL A PAGAR"', () => {
    // Padrão Froiz observado em QA 2026-11-28: total aparece como
    // "TOTAL A PAGAR" em vez de "TOTAL"; OCR às vezes imprime data com
    // pontos.
    const raw = [
      'SUPERMERCADOS FROIZ',
      'LUGO',
      '24.11.2026',
      'Pan molde integral       1,45',
      'Agua 1,5L                0,60',
      'TOTAL A PAGAR            2,05 €',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.supermarketSlug).toBe('froiz');
    expect(parsed.purchaseDate?.toISOString().slice(0, 10)).toBe('2026-11-24');
    expect(parsed.total).toBe(2.05);
  });

  it('OCR confusable "T0TAL" (zero no lugar de O) → total detectado', () => {
    const raw = [
      'DIA %',
      '24-11-2026',
      'Leche semi 1L            0,89',
      'T0TAL                    0,89',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.supermarketSlug).toBe('dia');
    expect(parsed.total).toBe(0.89);
  });

  it('IMPORTE TOTAL variante (Alcampo)', () => {
    const raw = [
      'ALCAMPO',
      '24/11/2026',
      'Aceite oliva 1L          4,99',
      'IMPORTE TOTAL            4,99 EUR',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.supermarketSlug).toBe('alcampo');
    expect(parsed.total).toBe(4.99);
  });

  it('TOTALIDAD (soma parcial IVA) NÃO é confundida com total final', () => {
    const raw = [
      'MERCADONA',
      '24/11/2026',
      'Pan 1,20',
      'TOTALIDAD IVA 4%         0,05',
      'TOTAL                    1,20',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.total).toBe(1.20);
  });

  it('S247 AJUSTE: SUBTOTAL NÃO vira TOTAL (bug prod Boss)', () => {
    // Ticket real tem SUBTOTAL antes do TOTAL. Antes do fix, regex casava
    // o `TOTAL` dentro de `SUBTOTAL` — se o scan last-first achasse o
    // SUBTOTAL primeiro (ou se não houvesse TOTAL separado), total
    // retornado era o subtotal (número errado na tela do user).
    const raw = [
      'MERCADONA',
      '24/11/2026',
      'Leche 1L                 1,09',
      'Pan molde                1,45',
      'SUBTOTAL                 2,54',
      'IVA 4%                   0,10',
      'TOTAL                    2,64',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.total).toBe(2.64);
  });

  it('S247 AJUSTE: ticket só com SUBTOTAL (sem TOTAL final) → total null, não subtotal', () => {
    // Edge case: OCR engoliu a última linha "TOTAL". Regex tinha
    // tendência a capturar SUBTOTAL como fallback silencioso — agora
    // retorna null explicitamente e UI mostra extraction-incomplete.
    const raw = [
      'MERCADONA',
      '24/11/2026',
      'Leche 1L                 1,09',
      'SUBTOTAL                 1,09',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.total).toBeNull();
  });

  it('item com € trailing e ponto no fim ("1,99 €.") é capturado', () => {
    // Observado em Froiz: OCR adiciona ponto final em algumas linhas.
    const raw = [
      'FROIZ',
      '24/11/2026',
      'Leche 1L                 1,09 €.',
      'TOTAL                    1,09',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.total).toBe(1.09);
    expect(parsed.items.find((i) => i.total === 1.09)).toBeDefined();
  });

  it('nota sem dados reconhecíveis retorna null em total/date mas slug não pode ser forçado', () => {
    const raw = ['LOREM IPSUM', 'DOLOR SIT AMET'].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.supermarketSlug).toBeNull();
    expect(parsed.total).toBeNull();
    expect(parsed.purchaseDate).toBeNull();
    expect(parsed.items).toEqual([]);
  });
});

describe('parseReceipt — Sprint 250 fallback chain (Boss probe PR #240)', () => {
  it('IMPORTE standalone (Carrefour sem "TOTAL" label) extrai total', () => {
    const raw = [
      'CARREFOUR MARKET',
      '29/11/2026',
      'PAN                      1,20',
      '4 ART. TOTAL A Pi e ,07', // linha TOTAL A PAGAR destruída
      'IMPORTE: 17,07 EUR',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.total).toBe(17.07);
  });

  it('IMPORTE TOTAL continua indo via TOTAL_LINE (não duplo-capturado)', () => {
    const raw = [
      'DIA',
      '24/11/2026',
      'IMPORTE TOTAL           12,50',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.total).toBe(12.5);
  });

  it('"sintal:" (OCR garblou "Total:" em Froiz amassado) extrai total', () => {
    const raw = [
      'FROIZ',
      '21/11/2026',
      'Pan                       1,10 Eur.',
      'sintal: 5,50 Eur.',
      'Tarjetas: 5,50 Eur.',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.total).toBe(5.5);
  });

  it('TOTAL strict ganha prioridade sobre IMPORTE e noisy fallback', () => {
    const raw = [
      'Mercadona',
      '24/11/2026',
      'IMPORTE: 99,99 EUR', // fallback wrong
      'TOTAL                    3,24 €',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.total).toBe(3.24);
  });

  it('IMPORTIDAD (noise) NÃO casa IMPORTE fallback', () => {
    const raw = [
      'IMPORTIDAD: 99,99',
    ].join('\n');
    const parsed = parseReceipt(raw);
    expect(parsed.total).toBeNull();
  });
});
