/*
* Event manager: to read and write all event like login, setTagValue (from script or user), Alarm, Message
*/

'use strict';

const eventstorage = require('./eventstorage');

const version = '1.00';

function EventsManager(_runtime) {
    var runtime = _runtime;
    var settings = runtime.settings;    // Settings
    var logger = runtime.logger;        // Logger

    var _init = function () {
        // Init Events database
        eventstorage.init(settings, logger).then(result => {
            logger.info('events.eventstorage-init successful!', true);
            _scheduleRetention();
        }).catch(function (err) {
            logger.error(`events.eventstorage-init failed ${err}`);
        });
    }

    /**
     * Retention: drop old events per settings.eventsRetentionDays / eventsRetentionMax.
     * Both default 0 = disabled (keep current behavior). Runs once after init and every 6h.
     */
    var _retentionTimer = null;
    var _scheduleRetention = function () {
        var days = settings.eventsRetentionDays;
        var max = settings.eventsRetentionMax;
        if ((!days || days <= 0) && (!max || max <= 0)) {
            return; // disabled
        }
        var run = function () {
            eventstorage.applyRetention(days, max).then(function (r) {
                if (r.deletedByAge || r.deletedByCount) {
                    logger.info(`events.retention removed ${r.deletedByAge} by age, ${r.deletedByCount} by count`);
                }
            }).catch(function (err) {
                logger.error(`events.retention failed ${err}`);
            });
        };
        run();
        _retentionTimer = setInterval(run, 6 * 3600 * 1000);
        if (_retentionTimer.unref) _retentionTimer.unref();
    }

    this.close = function () {
        if (_retentionTimer) {
            clearInterval(_retentionTimer);
            _retentionTimer = null;
        }
    }


    /**
     * Clear events of database
     * @param {*} all 
     * @returns 
     */
    this.clearEvents = function (all) {
        return new Promise(function (resolve, reject) {
            eventstorage.clearEvents(all).then(() => {
                resolve(true);
            }).catch(function (err) {
                reject(err);
            });
        });
    }

    /**
     * Return the events history
     */
    this.getEventsHistory = function (query, permission) {
        return new Promise(function (resolve, reject) {
            var history = [];
            // filters: type/user/deviceName/severity/limit/offset passed through to storage
            eventstorage.getEventsHistory(query.start, query.end, query).then(result => {
                // for (var i = 0; i < result.length; i++) {
                //     var alr = new AlarmHistory(result[i].nametype);
                //     alr.status = result[i].status;
                //     alr.text = result[i].text;
                //     alr.ontime = result[i].ontime;
                //     alr.offtime = result[i].offtime;
                //     alr.acktime = result[i].acktime;
                //     alr.userack = result[i].userack;
                //     alr.group = result[i].grp;
                // }
                // resolve(history);
                resolve(result);
            }).catch(function (err) {
                logger.error('events.eventstorage-get-history.failed: ' + err);
                reject(err);
            });
        });
    }

    /**
     * Insert Event 
     * @param {*} 
     * @returns 
     */
    // extra (optional): { user, deviceName, severity } — PRO only passes (type, text)
    this.addEvent = function (type, text, extra) {
        return new Promise(function (resolve, reject) {
            var e = extra || {};
            eventstorage.addEvent(new EventHistory(type, text, e.user, e.deviceName, e.severity)).then(function (result) {
                resolve(true);
            }).catch(function (err) {
                reject(err);
            });
        });
    }

    this.getEventsStats = function (query) {
        return eventstorage.getEventsStats(
            query && query.start,
            query && query.end
        );
    }

    this.EventTypes = EventTypes;

    _init();
}

function EventHistory(type, text, user, deviceName, severity) {
    this.type = type;
    this.text = text;
    this.ontime = new Date().getTime();
    this.user = user || null;
    this.deviceName = deviceName || null;
    this.severity = severity || null;
}

const EventTypes = {
    LOGIN: 'login',
    LOGOUT: 'logout',
    DEVICE_SET_VALUE: 'device-set-value',
    DEVICE_START: 'device-start',
    DEVICE_STOP: 'device-stop',
    SCRIPT: 'script',
    ALARM: 'alarm',
    NOTIFICATION: 'notification',
    REPORT: 'report',
    SYSTEM: 'system',
    CLIENT_CONNECT: 'client-connect',
    CLIENT_DISCONNECT: 'client-disconnect'
}

module.exports = {
    create: function (runtime) {
        return new EventsManager(runtime);
    },
}
