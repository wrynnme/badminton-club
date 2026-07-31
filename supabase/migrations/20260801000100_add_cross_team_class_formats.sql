alter table tournament_classes drop constraint if exists tournament_classes_format_check;
alter table tournament_classes add constraint tournament_classes_format_check
  check (format = any (array['group_only','group_knockout','knockout_only','cross_team_only','cross_team_knockout']));
