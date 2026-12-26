import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Database, Tx } from '../db/database';
import { TIME_ZONE, TODAY } from '../guard/guard-data';
import { DayPatrol, ScheduledRoute, slotsOfDay } from '../patrols/patrol-schedule';
import { TOLERANCE_MINUTES } from '../attendance/attendance';
import { ANSWERED_AT_SQL, DUE_AT_SQL } from '../requests/response-deadlines';
import { EXPIRING_PERSONS, EXPIRING_WORKERS } from '../insurance/insurance-documents.controller';
import { rolesWith } from '../authz/community-roles';
import { Action } from '../authz/permissions';
import { PushService } from './push.service';

/** Cada cuánto se mira. */
const SWEEP_MS = 60_000;
/** Lo que pasó hace más que esto ya no avisa (la API estuvo apagada). */
const STALE_HOURS = 12;
/** Quienes reciben estos avisos: arman el cuadrante y las rondas del barrio. */
const BOSS_ACTIONS: Action[] = ['attendance.manage', 'patrols.manage'];
/** Quienes atienden pedidos: reciben el aviso de uno atrasado que nadie tiene asignado. */
const REQUEST_ACTIONS: Action[] = ['requests.manage'];
/** Quienes manejan obras y el padrón: reciben los avisos de seguros. */
const OFFICE_ACTIONS: Action[] = ['works.manage', 'registry.manage'];

/**
 * Avisos al teléfono de quien manda en la guardia: alguien del cuadrante no tomó su turno a los 10
 * minutos de la hora, o una ronda programada no empezó a los 30 minutos. La API mira cada minuto;
 * `staff_alerts` anota lo avisado, así nada avisa dos veces.
 */
@Injectable()
export class StaffAlerts implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Avisos de la guardia');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Database,
    private readonly push: PushService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => {
      this.sweep().catch((err) => this.logger.warn(`No se pudo revisar la guardia: ${String(err)}`));
    }, SWEEP_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Revisa barrio por barrio. `at` es la hora que se toma como ahora (las pruebas la fijan). */
  async sweep(at: Date = new Date()): Promise<void> {
    const { rows: communities } = await this.db.query<{ id: string }>('select id from communities');
    for (const { id: communityId } of communities) {
      await this.db.withCommunity(communityId, async (tx) => {
        await this.absences(tx, communityId, at);
        await this.missedPatrols(tx, communityId, at);
        await this.insurance(tx, communityId);
        await this.overdueRequests(tx, communityId);
      });
    }
  }

  private async absences(tx: Tx, communityId: string, at: Date) {
    const { rows } = await tx.query<{ id: string; fullName: string; time: string; post: string | null }>(
      `select d.id, u.full_name as "fullName", to_char(d.starts_at at time zone '${TIME_ZONE}', 'HH24:MI') as time,
              gp.name as post
         from duty_slots d
         join users u on u.id = d.user_id
         left join guard_posts gp on gp.id = d.guard_post_id
        where d.cancelled_at is null
          and d.starts_at <= $1::timestamptz - make_interval(mins => ${TOLERANCE_MINUTES})
          and d.starts_at > $1::timestamptz - make_interval(hours => ${STALE_HOURS})
          and not exists (select 1 from shifts s
                           where s.user_id = d.user_id and s.started_at < d.ends_at
                             and coalesce(s.ended_at, $1::timestamptz) > d.starts_at)
          -- Quien tiene franco o licencia ese día no falta.
          and not exists (select 1 from duty_leaves l
                           where l.user_id = d.user_id and l.cancelled_at is null
                             and (d.starts_at at time zone '${TIME_ZONE}')::date between l.from_date and l.to_date)
        order by d.starts_at`,
      [at],
    );
    for (const slot of rows) {
      if (!(await this.firstTime(tx, communityId, 'absence', slot.id))) continue;
      this.push.notifyAfter(tx, await bossesOf(tx, communityId), {
        title: `${slot.fullName} no tomó su turno`,
        body: `Tenía que entrar a las ${slot.time}${slot.post ? ` en ${slot.post}` : ''}.`,
        url: `/b/${communityId}/presentismo`,
        tag: `guardia-falta-${slot.id}`,
        topic: 'guard',
      });
    }
  }

  private async missedPatrols(tx: Tx, communityId: string, at: Date) {
    const { rows: day } = await tx.query<{ date: string; weekday: number }>(
      `select to_char(($1::timestamptz at time zone '${TIME_ZONE}')::date, 'YYYY-MM-DD') as date,
              extract(isodow from ($1::timestamptz at time zone '${TIME_ZONE}')::date)::int as weekday`,
      [at],
    );
    const { rows: routes } = await tx.query<ScheduledRoute>(
      `select id, name, weekdays::int[] as weekdays,
              array(select to_char(t, 'HH24:MI') from unnest(times) t order by t) as times
         from patrol_routes where retired_at is null and cardinality(times) > 0`,
    );
    if (routes.length === 0) return;
    const { rows: patrols } = await tx.query<DayPatrol>(
      `select p.id, p.route_id as "routeId", p.guard_name as "guardName", p.started_at as "startedAt",
              e.ended_at as "endedAt"
         from patrols p left join patrol_ends e on e.patrol_id = p.id
        where p.started_at >= ($1::date::timestamp - interval '15 minutes') at time zone '${TIME_ZONE}'`,
      [day[0].date],
    );
    const staleBefore = at.getTime() - STALE_HOURS * 3_600_000;
    for (const slot of slotsOfDay(routes, patrols, day[0], at)) {
      if (slot.state !== 'missed') continue;
      if (new Date(`${day[0].date}T${slot.time}:00-03:00`).getTime() < staleBefore) continue;
      const ref = `${slot.routeId}:${day[0].date}:${slot.time}`;
      if (!(await this.firstTime(tx, communityId, 'missed_patrol', ref))) continue;
      this.push.notifyAfter(tx, await bossesOf(tx, communityId), {
        title: `Ronda sin hacer: ${slot.routeName}`,
        body: `La de las ${slot.time} no empezó.`,
        url: `/b/${communityId}/rondas`,
        tag: `guardia-ronda-${ref}`,
        topic: 'guard',
      });
    }
  }

  /**
   * Seguros y ART de quienes todavía pueden entrar: uno avisa al entrar en los días de anticipación que eligió el barrio antes de
   * vencer y otra vez al vencer. Renovado, la fecha nueva vuelve a contar.
   */
  private async insurance(tx: Tx, communityId: string) {
    const { rows } = await tx.query<{
      kind: string;
      id: string;
      fullName: string;
      lots: { code: string }[];
      workDescription: string | null;
      untilDate: string;
      shown: string;
      expired: boolean;
      daysLeft: number;
    }>(
      `select e.kind, e.id, e."fullName", e.lots, e."workDescription", to_char(e.until, 'YYYY-MM-DD') as "untilDate",
              to_char(e.until, 'DD/MM') as shown, e.until < ${TODAY} as expired, (e.until - ${TODAY})::int as "daysLeft"
         from (${EXPIRING_WORKERS} union all ${EXPIRING_PERSONS}) e
        order by e.until, e."fullName"`,
    );
    for (const row of rows) {
      const ref = `${row.kind}:${row.id}:${row.untilDate}:${row.expired ? 'expired' : 'soon'}`;
      if (!(await this.firstTime(tx, communityId, 'insurance', ref))) continue;
      const where = [
        row.workDescription ? `Obra: ${row.workDescription}` : null,
        row.lots.map((l) => `UF ${l.code}`).join(', ') || null,
      ]
        .filter(Boolean)
        .join(', ');
      const when = row.expired
        ? `Venció el ${row.shown}.`
        : `Vence el ${row.shown} (${row.daysLeft === 0 ? 'hoy' : row.daysLeft === 1 ? 'mañana' : `en ${row.daysLeft} días`}).`;
      this.push.notifyAfter(tx, await usersWith(tx, communityId, OFFICE_ACTIONS), {
        title: `${row.expired ? 'Seguro vencido' : 'Seguro por vencer'}: ${row.fullName}`,
        body: where ? `${when} ${where}.` : when,
        url: `/b/${communityId}/inicio`,
        tag: `guardia-seguro-${ref}`,
        topic: 'insurance',
      });
    }
  }

  /**
   * Pedidos abiertos sin respuesta de quien los atiende, pasado el plazo de su tipo: avisa una vez a
   * quien lo tiene asignado o, sin asignar, a quienes atienden pedidos en el barrio.
   */
  private async overdueRequests(tx: Tx, communityId: string) {
    const { rows } = await tx.query<{ id: string; title: string; lotCode: string; assignee: string | null }>(
      `select r.id, r.title, l.code as "lotCode",
              (select a.assignee_id from request_assignments a where a.request_id = r.id
                order by a.created_at desc, a.id desc limit 1) as assignee
         from requests r join lots l on l.id = r.lot_id
        where now() > ${DUE_AT_SQL} and ${ANSWERED_AT_SQL} is null
          and coalesce((select u.status_to from request_updates u
                         where u.request_id = r.id and u.status_to is not null
                         order by u.created_at desc, u.id desc limit 1), 'open') in ('open', 'in_progress')
        order by r.created_at`,
    );
    for (const row of rows) {
      if (!(await this.firstTime(tx, communityId, 'request_overdue', row.id))) continue;
      const to = row.assignee ? [row.assignee] : await usersWith(tx, communityId, REQUEST_ACTIONS);
      this.push.notifyAfter(tx, to, {
        title: `Pedido sin responder: UF ${row.lotCode}`,
        body: `«${row.title}» pasó el plazo de respuesta.`,
        url: `/b/${communityId}/pedidos/${row.id}`,
        tag: `guardia-pedido-${row.id}`,
        topic: 'requests',
      });
    }
  }

  /** Anota el aviso; falso si ya se había dado. */
  private async firstTime(tx: Tx, communityId: string, kind: string, ref: string): Promise<boolean> {
    const inserted = await tx.query(
      `insert into staff_alerts (community_id, kind, ref) values ($1, $2, $3) on conflict do nothing`,
      [communityId, kind, ref],
    );
    return inserted.rowCount === 1;
  }
}

/** Quienes arman el cuadrante o las rondas del barrio (de fábrica, la administración y el jefe), con la cuenta activa. */
const bossesOf = (tx: Tx, communityId: string) => usersWith(tx, communityId, BOSS_ACTIONS);

/** Las cuentas activas con un rol del barrio que tiene alguna de esas acciones, con los ajustes del barrio. */
async function usersWith(tx: Tx, communityId: string, actions: Action[]): Promise<string[]> {
  const roles = await rolesWith(tx, communityId, actions);
  const { rows } = await tx.query<{ id: string }>(
    `select distinct u.id from role_assignments ra join users u on u.id = ra.user_id
      where ra.community_id = $1 and ra.role = any($2::text[]) and u.is_active`,
    [communityId, roles],
  );
  return rows.map((r) => r.id);
}
