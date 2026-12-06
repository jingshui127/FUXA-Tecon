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
                    if (++done === alters.length) resolve();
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
 * Return the Events history
 */
function getEventsHistory(from, to) {
    return new Promise(function (resolve, reject) {
        if (!db_event) {
            reject(false);
        } else {
            var start = from || 0;
            var end = to || Number.MAX_SAFE_INTEGER;
            var sql = "SELECT * FROM chronicle WHERE ontime BETWEEN ? and ? ORDER BY ontime DESC";
            db_event.all(sql, [start, end], function (err, rows) {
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
    getEventsHistory: getEventsHistory,
    addEvent: addEvent
};
