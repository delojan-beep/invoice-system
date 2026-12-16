-- US dollars read "US$", matching "CA$", so the two can't be mistaken for each other.
-- USD was added by hand in Admin → Lists with the symbol "$$". Only that value, or a bare "$", is changed.
update public.currencies set symbol = 'US$' where code = 'USD' and symbol in ('$$', '$');
