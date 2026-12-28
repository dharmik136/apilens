# querybench

Shows how long the pages of the dashboard take to read their numbers when a project has a lot of requests, and
whether a change makes them faster without changing a number.

It starts a ClickHouse of its own (the version the tests use, with the memory limit of `deploy/compose`) and fills it
with 30 days of made-up requests, through the server's own insert code: one large project and three small ones, 200
routes, 4 apps, 3 environments, 5,000 consumers, 3 to 4% errors, latencies with a long tail, and bodies of 1 to 2 KB on
one request in five. The same settings give the same requests every time. Then it calls the real API the way the
Traffic and Explore pages do, for 1 hour, 24 hours and 7 days, and reads from ClickHouse's own query log what each
statement cost.

## Run it

You need Docker, Go, about 35 GB of free disk and an hour. It is not part of the normal CI.

```bash
# this checkout only
tools/querybench/run.sh

# this checkout next to another version, on the same data
BASE=main-sandbox tools/querybench/run.sh

# a quick try, a few minutes
ROWS=2000000 RUNS=3 tools/querybench/run.sh
```

| Setting | Default | Meaning |
| --- | --- | --- |
| `BASE` | none | Git ref to compare with. |
| `ROWS` | `50000000` | Requests of the large project over 30 days. |
| `RUNS` | `5` | Timed runs of each read, after one that does not count. |
| `MINUTES` | `45` | Longest time to load. When it runs out, the history is shorter than 30 days and the last days are complete. |
| `WORK_DIR` | `/tmp/querybench` | Data, binaries and results. Use an empty folder for each run and delete it afterwards (with `sudo`: the data belongs to ClickHouse's user). |
| `CLICKHOUSE_MEMORY` | `4g` | Memory limit of ClickHouse while measuring. |
| `END` | the current hour | Full hour the data ends at, such as `2026-12-28T11:00:00Z`. |

## Read the result

Each line is one thing a person sees: the median time of its runs, the rows and bytes ClickHouse read for it, and the
memory of its largest statement. The indented lines are its statements. With `BASE`, the run ends with a table of both
versions (also in `report.md` in the working folder) and fails when an answer differs. Percentiles are estimates that
vary a little from run to run, so they may differ by up to 2%; everything else must be equal. A few
lists leave the order of equal entries open; when the old code already varies between its own runs, the table says so
instead of failing.

The calls and the data are in `internal/analytics/query/querybench_test.go` and `querybench_data_test.go`, behind the
build tag `querybench`. To measure another page, add its calls to `benchCalls`.
