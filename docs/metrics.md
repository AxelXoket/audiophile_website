# Metrics

No exporter or storage is configured here. Review the instruments and labels below before adding one.

## Database Metrics

Npgsql reports database command time in seconds through `db.client.operation.duration`.
Six application paths set a fixed `db.client.connection.pool.name` label for this metric.
They use `catalog.read`, `catalog.worker`, `catalog.observer`, `accounts`, `membership` and `research`.
The local PostgreSQL demo and test connections fall outside this list.
The accounts, research and catalog worker checks use a single probe query per data source.
They do not measure the number of commands in a full workflow.
The driver also reports the database system, server address and port.
Before enabling any export, keep only approved pool names and discard the other labels.

## HTTP Metrics

Both API processes expose the `Catalog.Http` meter. Subscribe to `catalog.http.requests` for counts and `catalog.http.duration` for elapsed seconds. The measurements use four labels.

| Label | Meaning |
| --- | --- |
| `service` | `catalog` or `accounts` |
| `operation` | A fixed action such as `products`, `password` or `google_callback`. Unclassified requests use `other`. |
| `status` | Application response code from 100 to 599, or zero if unavailable |
| `state` | `complete`, `cancelled`, `timeout` or `faulted` |

Read the status and state together. An interruption before headers start records zero. An empty success keeps the code selected by the application. A handled error can finish as `503 complete`. A stream that fails after its 200 headers keeps 200 and records the final state.

Timing ends when the application returns or throws. It cannot confirm delivery to the client. Requests rejected by Kestrel before the application runs are outside this meter.

These labels exclude request paths, query values, account identifiers, credentials, headers, bodies and exception details. The built-in ASP.NET Core metrics have a separate set of labels.
