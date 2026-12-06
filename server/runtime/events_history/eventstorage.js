/**
 *  Module to manage the events history in a database
 *  Table: 'chronicle'
 *
 *  Derived from FUXA PRO 1.3.6 events_history/eventstorage.js, with two fixes:
 *  1) SQL injection: PRO used string concatenation for INSERT; this uses bound params.
 *  2) Structured audit columns: user / deviceName / severity added (PRO only has type/text/ontime).
 */

'use strict';

const path = require('path');
var sqlite3 = require('sqlite3').verbose();

var settings
var logger;         // Application logger
var db_event;       // Database of events

/**
 * Init and bind the database resource
 * @param {*} _settings
 * @param {*} _log
 */
function init(_settings, _log) {
    settings = _settings;
    logger = _log;

    return _bind();
}

/**
 * Bind the database resource by create the table if not exist.
 * ALTER TABLE is best-effort so an existing PRO 'events.fuxap.db' with the old
 * 4-column schema keeps working (new columns simply read back as null).
 */
function _bind() {
    return new Promise(function (resolve, reject) {
        var dbfile = path.join(settings.workDir, 'events.fuxap.db');
        db_event = new sqlite3.Database(dbfile, function (err) {
            if (err) {
                logger.error(`eventstorage.bind failed! ${err}`);
                reject(err);
            }
            logger.info(`eventstorage.connected ${dbfile} database`, true);
        });
        var create = "CREATE TABLE if not exists chronicle (Sn INTEGER, type TEXT, text TEXT, ontime INTEGER, user TEXT, deviceName TEXT, severity TEXT, PRIMARY KEY(Sn AUTOINCREMENT));";
        db_event.exec(create, function (err) {
            if (err) {
                logger.error(`eventstorage.bind failed! ${err}`);
                return reject(err);
            }
            // add columns to a legacy PRO table, ignore "duplicate column name"
            var alters = [
                "ALTER TABLE chronicle ADD COLUMN user TEXT",
                "ALTER TABLE chronicle ADD COLUMN deviceName TEXT",
                "ALTER TABLE chronicle ADD COLUMN severity TEXT"
            ];
            var done = 0;
            alters.forEach(function (sql) {
                db_event.exec(sql, function (e) {
                    // duplicate-column is expected on a fresh table; anything else is a real error
                    if (e && !/duplicate column name/i.test(e.message)) {
                        logger.warn(`eventstorage.add-column: ${e.message}`);
                    }
                    if (++done === alters.length) {
                        // index for time-range queries (list/paging/stats all filter or sort by ontime)
                        db_event.exec("CREATE INDEX IF NOT EXISTS idx_chronicle_ontime ON chronicle(ontime);", function (ei) {
                            if (ei) logger.warn(`eventstorage.create-index: ${ei.message}`);
                            // composite index helps keyset paging (ontime desc, Sn desc tiebreak)
                            db_event.exec("CREATE INDEX IF NOT EXISTS idx_chronicle_ontime_sn ON chronicle(ontime DESC, Sn DESC);", function (ei2) {
                                if (ei2) logger.warn(`eventstorage.create-index2: ${ei2.message}`);
                                resolve();
                            });
                        });
                    }
                });
            });
        });
    });
}

/**
 * Clear all Events from table
 */
function clearEvents(all) {
    return new Promise(function (resolve, reject) {
        var sql = "DELETE FROM chronicle;";
        db_event.exec(sql, function (err) {
            if (err) {
                reject(err);
            } else {
                resolve();
            }
        });
    });
}

/**
 * Apply retention policy: drop events older than `days` and/or beyond the newest `max` rows.
 * Both are optional; 0/undefined means "no limit on that axis". Safe to call repeatedly.
 * Returns { deletedByAge, deletedByCount } for logging.
 */
function applyRetention(days, max) {
    return new Promise(function (resolve, reject) {
        var result = { deletedByAge: 0, deletedByCount: 0 };
        var runCount = function () {
            if (!max || max <= 0) return resolve(result);
            // keep the newest `max` rows, delete everything older by Sn
            var sql = "DELETE FROM chronicle WHERE Sn NOT IN (SELECT Sn FROM chronicle ORDER BY ontime DESC, Sn DESC LIMIT ?);";
            db_event.run(sql, [max], function (err) {
                if (err) return reject(err);
                result.deletedByCount = this ? this.changes : 0;
                resolve(result);
            });
        };
        if (days && days > 0) {
            var cutoff = Date.now() - days * 24 * 3600 * 1000;
            db_event.run("DELETE FROM chronicle WHERE ontime < ?;", [cutoff], function (err) {
                if (err) return reject(err);
                result.deletedByAge = this ? this.changes : 0;
                runCount();
            });
        } else {
            runCount();
        }
    });
}

/**
 * Return the Events history.
 * filters (optional): { type, user, deviceName, severity, limit, offset }
 * All filter values are bound parameters (no string concatenation).
 * Keeps PRO's 2-argument call (from, to) working.
 */
function getEventsHistory(from, to, filters) {
    return new Promise(function (resolve, reject) {
        if (!db_event) {
            reject(false);
        } else {
            var f = filters || {};
            var start = from || 0;
            var end = to || Number.MAX_SAFE_INTEGER;
            var where = ["ontime BETWEEN ? and ?"];
            var params = [start, end];
            [['type', f.type], ['user', f.user], ['deviceName', f.deviceName], ['severity', f.severity]].forEach(function (pair) {
                if (pair[1] !== undefined && pair[1] !== null && pair[1] !== '') {
                    where.push(pair[0] + " = ?");
                    params.push(pair[1]);
                }
            });
            var sql = "SELECT * FROM chronicle WHERE " + where.join(" AND ") + " ORDER BY ontime DESC, Sn DESC";
            var limit = parseInt(f.limit, 10);
            // Keyset paging: pass beforeSn = last row's Sn of the previous page.
            // Avoids deep OFFSET scans; Sn DESC is the tiebreak so cursor is stable.
            var beforeSn = parseInt(f.beforeSn, 10);
            if (limit > 0) {
                if (beforeSn > 0) {
                    sql = "SELECT * FROM chronicle WHERE " + where.join(" AND ") + " AND Sn < ? ORDER BY ontime DESC, Sn DESC LIMIT ?";
                    params.push(beforeSn, limit);
                } else {
                    sql += " LIMIT ? OFFSET ?";
                    params.push(limit, parseInt(f.offset, 10) || 0);
                }
            }
            db_event.all(sql, params, function (err, rows) {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows);
                }
            });
        }
    });
}

/**
 * Aggregate event counts for stats: Top-N by type and per-day distribution.
 */
function getEventsStats(from, to) {
    return new Promise(function (resolve, reject) {
        if (!db_event) {
            reject(false);
        } else {
            var start = from || 0;
            var end = to || Number.MAX_SAFE_INTEGER;
            var byTypeSql = "SELECT type, COUNT(*) AS count FROM chronicle WHERE ontime BETWEEN ? and ? GROUP BY type ORDER BY count DESC";
            var byDaySql = "SELECT strftime('%Y-%m-%d', ontime/1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS count FROM chronicle WHERE ontime BETWEEN ? and ? GROUP BY day ORDER BY day";
            var bySeveritySql = "SELECT severity, COUNT(*) AS count FROM chronicle WHERE ontime BETWEEN ? and ? GROUP BY severity ORDER BY count DESC";
            db_event.all(byTypeSql, [start, end], function (err, byType) {
                if (err) return reject(err);
                db_event.all(byDaySql, [start, end], function (err, byDay) {
                    if (err) return reject(err);
                    db_event.all(bySeveritySql, [start, end], function (err, bySeverity) {
                        if (err) return reject(err);
                        resolve({ byType: byType, byDay: byDay, bySeverity: bySeverity, total: byType.reduce(function (a, r) { return a + r.count; }, 0) });
                    });
                });
            });
        }
    });
}

/**
 * Set Event value in database.
 * eventToStore = { type, text, ontime, user?, deviceName?, severity? }
 * Uses bound parameters so quotes in text/user cannot break the SQL.
 */
function addEvent(eventToStore) {
    return new Promise(function (resolve, reject) {
        if (!eventToStore) {
            return resolve();
        }
        var sql = "INSERT INTO chronicle (type, text, ontime, user, deviceName, severity) VALUES (?, ?, ?, ?, ?, ?);";
        var vals = [
            eventToStore.type || '',
            eventToStore.text || '',
            eventToStore.ontime || Date.now(),
            eventToStore.user || null,
            eventToStore.deviceName || null,
            eventToStore.severity || null
        ];
        db_event.run(sql, vals, function (err) {
            if (err) {
                logger.error('eventstorage.failed-to-set: ' + err);
                reject(err);
            } else {
                resolve();
            }
        });
    });
}

/**
 * Close the database
 */
function close() {
    if (db_event) {
        db_event.close();
    }
}

module.exports = {
    init: init,
    close: close,
    clearEvents: clearEvents,
    applyRetention: applyRetention,
    getEventsHistory: getEventsHistory,
    getEventsStats: getEventsStats,
    addEvent: addEvent
};
