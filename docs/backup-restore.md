# Backup and restore drill

This is the repeatable local drill for PostgreSQL. Run it against a scratch
database, never against the development database that contains work you need.

## Backup

```bash
docker exec hookrelay-postgres-1 pg_dump \
  --username=hookrelay --format=custom --file=/tmp/hookrelay.dump hookrelay
docker cp hookrelay-postgres-1:/tmp/hookrelay.dump ./tmp/hookrelay.dump
```

For production, write the dump to encrypted object storage with a retention
policy and keep the database credentials outside the image or repository.

## Restore drill

```bash
docker exec hookrelay-postgres-1 createdb --username=hookrelay hookrelay_restore_drill
docker cp ./tmp/hookrelay.dump hookrelay-postgres-1:/tmp/hookrelay.dump
docker exec hookrelay-postgres-1 pg_restore \
  --username=hookrelay --dbname=hookrelay_restore_drill --clean --if-exists \
  /tmp/hookrelay.dump
docker exec hookrelay-postgres-1 psql --username=hookrelay \
  --dbname=hookrelay_restore_drill --command \
  'SELECT (SELECT count(*) FROM events) AS events, (SELECT count(*) FROM deliveries) AS deliveries;'
```

The drill passes when `pg_restore` exits zero, the application can run its
migrations against the restored database, and event/delivery counts match the
source snapshot. Drop the scratch database after recording the result:

```bash
docker exec hookrelay-postgres-1 dropdb --username=hookrelay hookrelay_restore_drill
```

Record the date, dump duration, restore duration, source counts, restored counts,
and result in `docs/capacity.md`. A quarterly production drill is the target.
