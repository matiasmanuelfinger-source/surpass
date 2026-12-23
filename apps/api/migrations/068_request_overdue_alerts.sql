-- Aviso de un pedido sin responder pasado su plazo: se anota en staff_alerts como los demás.
alter table staff_alerts drop constraint staff_alerts_kind_check;
alter table staff_alerts add constraint staff_alerts_kind_check
  check (kind in ('absence', 'missed_patrol', 'insurance', 'request_overdue'));
