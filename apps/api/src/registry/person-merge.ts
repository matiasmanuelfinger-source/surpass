/**
 * Personas unidas: la duplicada queda con `merged_into` apuntando a la que queda y su historia no
 * se toca. Las reglas que miran a una persona usan estos fragmentos para contarlas como una sola.
 */

/** La persona que cuenta: la que queda si esta se unió a otra, o ella misma. */
export const effectivePerson = (expr: string) =>
  `coalesce((select pm.merged_into from persons pm where pm.id = ${expr}), ${expr})`;

/** `column` es la persona `personExpr` o una que se unió a ella. */
export const samePersonAs = (column: string, personExpr: string) =>
  `${column} in (select pa.id from persons pa where pa.id = ${personExpr} or pa.merged_into = ${personExpr})`;
