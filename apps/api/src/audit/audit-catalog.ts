/**
 * Catálogo de lo que la API deja en la auditoría: a qué área pertenece cada acción y cómo se lee
 * en castellano. Una acción nueva se suma acá (hay una prueba que lo exige).
 */
export const AUDIT_AREAS = [
  'security',
  'registry',
  'users',
  'invitations',
  'announcements',
  'amenities',
  'requests',
  'settings',
  'reports',
] as const;
export type AuditArea = (typeof AUDIT_AREAS)[number];

export const AUDIT_AREA_LABEL: Record<AuditArea, string> = {
  security: 'Guardia',
  registry: 'Padrón',
  users: 'Usuarios',
  invitations: 'Invitaciones',
  announcements: 'Comunicados',
  amenities: 'Reservas',
  requests: 'Pedidos y reclamos',
  settings: 'Configuración',
  reports: 'Reportes',
};

/** Las acciones de plataforma no tienen área: no aparecen en la auditoría de un barrio. */
export const AUDIT_CATALOG: Record<string, { area: AuditArea | null; label: string }> = {
  'shift.open': { area: 'security', label: 'Abrió su turno' },
  'shift.close': { area: 'security', label: 'Cerró su turno' },
  'shift.handover_read': { area: 'security', label: 'Recibió el turno y dejó constancia de haber leído las novedades' },
  'movement.entry': { area: 'security', label: 'Registró un ingreso' },
  'guard.offline_package': { area: 'security', label: 'Bajó al puesto los datos para trabajar sin conexión' },
  'movement.exit': { area: 'security', label: 'Registró un egreso' },
  'movement.correct': { area: 'security', label: 'Corrigió o anuló un movimiento' },
  'visit.reject': { area: 'security', label: 'Asentó el rechazo de una visita' },
  'block.create': { area: 'security', label: 'Bloqueó el ingreso de una persona o un vehículo' },
  'block.lift': { area: 'security', label: 'Levantó un bloqueo' },
  'device.create': { area: 'security', label: 'Dio de alta un equipo del acceso' },
  'device.new_key': { area: 'security', label: 'Generó una clave nueva para un equipo del acceso' },
  'device.retire': { area: 'security', label: 'Dio de baja un equipo del acceso' },
  'device.reactivate': { area: 'security', label: 'Volvió a poner en servicio un equipo del acceso' },
  'device.simulate': { area: 'security', label: 'Simuló una lectura de un equipo del acceso' },
  'device.open': { area: 'security', label: 'Abrió la barrera a mano desde el puesto' },
  'parcel.receive': { area: 'security', label: 'Recibió un paquete en la guardia' },
  'parcel.hand_off': { area: 'security', label: 'Registró la salida de un paquete de la guardia' },
  'amenity.create': { area: 'amenities', label: 'Dio de alta un espacio común' },
  'amenity.update': { area: 'amenities', label: 'Cambió el horario o los límites de un espacio común' },
  'amenity.retire': { area: 'amenities', label: 'Dio de baja un espacio común' },
  'amenity.reactivate': { area: 'amenities', label: 'Volvió a poner en servicio un espacio común' },
  'booking.create': { area: 'amenities', label: 'Reservó un espacio común' },
  'booking.cancel': { area: 'amenities', label: 'Canceló una reserva' },
  'request.create': { area: 'requests', label: 'Abrió un pedido o reclamo' },
  'request.update': { area: 'requests', label: 'Respondió o cambió el estado de un pedido' },
  'vehicle_tag.add': { area: 'registry', label: 'Asignó un TAG a un vehículo' },
  'vehicle_tag.remove': { area: 'registry', label: 'Quitó el TAG de un vehículo' },
  'block.hit': { area: 'security', label: 'Intentó registrar a alguien bloqueado: el ingreso se frenó' },
  'work.create': { area: 'registry', label: 'Cargó una obra' },
  'work.update': { area: 'registry', label: 'Cambió el plazo, el horario o el responsable de una obra' },
  'work.close': { area: 'registry', label: 'Dio por terminada una obra' },
  'work.worker_add': { area: 'registry', label: 'Sumó a una persona al personal de una obra' },
  'work.worker_update': { area: 'registry', label: 'Renovó el seguro de una persona de una obra' },
  'work.worker_remove': { area: 'registry', label: 'Quitó a una persona del personal de una obra' },
  'event.create': { area: 'invitations', label: 'Armó un evento con su lista de invitados' },
  'event.guests_add': { area: 'invitations', label: 'Sumó invitados a la lista de un evento' },
  'event.guest_remove': { area: 'invitations', label: 'Quitó a un invitado de la lista de un evento' },
  'event.cancel': { area: 'invitations', label: 'Canceló un evento' },
  'emergency.raise': { area: 'security', label: 'Avisó una emergencia desde el portal' },
  'emergency.cancel': { area: 'security', label: 'Canceló una emergencia que avisó sin querer' },
  'emergency.acknowledge': { area: 'security', label: 'Tomó una emergencia: va en camino' },
  'emergency.close': { area: 'security', label: 'Cerró una emergencia y contó qué pasó' },
  'logbook.create': { area: 'security', label: 'Escribió en el libro de novedades' },
  'consultation_request.create': { area: 'security', label: 'Consultó a la UF por el portal' },
  'consultation_request.cancel': { area: 'security', label: 'Retiró una consulta a la UF' },
  'consultation_request.answer': { area: 'security', label: 'Respondió una consulta de la guardia' },

  'registry.import': { area: 'registry', label: 'Importó el padrón desde una planilla' },
  'lot.create': { area: 'registry', label: 'Agregó una UF' },
  'lot.update': { area: 'registry', label: 'Cambió los datos de una UF' },
  'person.create': { area: 'registry', label: 'Agregó una persona al padrón' },
  'vehicle.create': { area: 'registry', label: 'Agregó un vehículo' },
  'pet.create': { area: 'registry', label: 'Agregó una mascota' },
  'resident.add': { area: 'registry', label: 'Vinculó a una persona con una UF' },
  'resident.remove': { area: 'registry', label: 'Quitó a una persona de una UF' },
  'resident.update': { area: 'registry', label: 'Cambió las fechas de un vínculo con la UF' },
  'person.update': { area: 'registry', label: 'Corrigió los datos de una persona' },
  'person.delete': { area: 'registry', label: 'Borró a una persona del padrón' },
  'vehicle.update': { area: 'registry', label: 'Corrigió un vehículo' },
  'vehicle.delete': { area: 'registry', label: 'Quitó un vehículo' },
  'pet.update': { area: 'registry', label: 'Corrigió una mascota' },
  'pet.delete': { area: 'registry', label: 'Quitó una mascota' },
  'household.member_add': { area: 'registry', label: 'Sumó a alguien a su grupo familiar desde el portal' },
  'household.member_remove': { area: 'registry', label: 'Quitó a alguien de su grupo familiar desde el portal' },

  'member.add': { area: 'users', label: 'Dio de alta a un usuario' },
  'member.remove': { area: 'users', label: 'Le quitó un rol a un usuario' },
  'member.activation_link': { area: 'users', label: 'Generó un enlace de activación' },
  'member.portal_access': { area: 'users', label: 'Le dio acceso al portal a un residente' },
  'household.portal_access': { area: 'users', label: 'Le dio acceso al portal a alguien de su familia' },
  'household.activation_link': { area: 'users', label: 'Generó el enlace de activación de alguien de su familia' },
  'account.activate': { area: 'users', label: 'Activó su cuenta' },
  'member.password_reset_link': { area: 'users', label: 'Generó un enlace para cambiar una contraseña' },
  'account.password_reset': { area: 'users', label: 'Cambió su contraseña con un enlace' },

  'authorization.create': { area: 'invitations', label: 'Creó una invitación' },
  'authorization.revoke': { area: 'invitations', label: 'Anuló una invitación' },
  'authorization.guest_update': { area: 'invitations', label: 'Un invitado cargó sus datos con su enlace' },

  'announcement.create': { area: 'announcements', label: 'Publicó o programó un comunicado' },
  'announcement.withdraw': { area: 'announcements', label: 'Retiró un comunicado' },
  'announcement.read': { area: 'announcements', label: 'Leyó un comunicado' },

  'gate.create': { area: 'settings', label: 'Agregó un acceso' },
  'guard_post.create': { area: 'settings', label: 'Agregó un puesto de guardia' },
  'gate.update': { area: 'settings', label: 'Cambió un acceso: nombre, baja o reactivación' },
  'guard_post.update': { area: 'settings', label: 'Cambió un puesto de guardia: nombre, baja o reactivación' },
  'community.rules_update': { area: 'settings', label: 'Cambió las reglas de acceso del barrio' },

  'report.export': { area: 'reports', label: 'Descargó una planilla de movimientos' },

  'community.create': { area: null, label: 'Creó un barrio' },
  'organization.create': { area: null, label: 'Creó una organización' },
  'auth.login_blocked': { area: null, label: 'Ingreso frenado por intentos fallidos' },
};

export const actionsOf = (area: AuditArea): string[] =>
  Object.entries(AUDIT_CATALOG)
    .filter(([, entry]) => entry.area === area)
    .map(([action]) => action);
