import { samePersonAs } from './person-merge';

/**
 * Lo que la guardia y la administración ven de un tercero del padrón, en SQL. Cuentan también las
 * notas y los papeles de una persona duplicada que se unió a esta.
 */

/** El último papel de cada tipo: la fecha del certificado de antecedentes y el vencimiento de los demás. */
export const PERSON_PAPERS = (person: string) => `
  json_build_object(
    'backgroundCheckOn', (select to_char(max(d.issued_on), 'YYYY-MM-DD') from person_documents d
                           where d.kind = 'background_check' and ${samePersonAs('d.person_id', person)}),
    'driverLicenseUntil', (select to_char(max(d.valid_until), 'YYYY-MM-DD') from person_documents d
                            where d.kind = 'driver_license' and ${samePersonAs('d.person_id', person)}),
    'monotributoUntil', (select to_char(max(d.valid_until), 'YYYY-MM-DD') from person_documents d
                          where d.kind = 'monotributo' and ${samePersonAs('d.person_id', person)}))`;

/** El semáforo de hoy: la última nota, con cuántas hay. Sin notas, nulo. */
export const PERSON_BEHAVIOR = (person: string) => `
  (select json_build_object('rating', n.rating, 'note', n.note, 'at', n.created_at, 'authorName', n.author_name,
                            'count', (select count(*)::int from person_notes c where ${samePersonAs('c.person_id', person)}))
     from person_notes n where ${samePersonAs('n.person_id', person)}
    order by n.created_at desc, n.id desc limit 1)`;
