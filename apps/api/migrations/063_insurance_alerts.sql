-- Avisos de seguros y ART vencidos o por vencer: se anotan en staff_alerts como los demás, y es un
-- tema más que se puede apagar.
alter table staff_alerts drop constraint staff_alerts_kind_check;
alter table staff_alerts add constraint staff_alerts_kind_check
  check (kind in ('absence', 'missed_patrol', 'insurance'));

alter table push_muted_topics drop constraint push_muted_topics_topic_check;
alter table push_muted_topics add constraint push_muted_topics_topic_check
  check (topic in ('parcels', 'requests', 'announcements', 'fees', 'bookings', 'polls', 'infractions', 'guard',
                   'insurance'));
