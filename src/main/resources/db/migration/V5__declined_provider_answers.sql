alter table simulated_provider_operations
  drop constraint simulated_provider_operations_status_check,
  add constraint simulated_provider_operations_status_check
    check (status in ('accepted','declined'));
