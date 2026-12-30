#!/bin/sh
# The worker's health check: healthy while it takes jobs (`/health/ready`). It also ends a worker that stands still, so that the
# container's restart rule starts it again: Docker marks a container unhealthy and does nothing more.
#
# Standing still is no answer at all from `/health/live`, eight checks in a row (two to four minutes). "Not ready" and "held" are
# answers, and a worker with much to do answers too: photos and papers are made outside the thread that does. Counting begins with
# the first answer since the start, so a slow start is never ended.
#
# First comes the signal of an ordinary stop, which lets the running jobs end if the program still hears it. Two checks later
# comes the one that no program can refuse. A job cut off goes back to its queue under its own key.
#
# The program is the child of the container's first process (`init: true` in Compose), which can't be ended from inside.
STOP_AT=8
END_AT=10

# In the container's own memory, which is empty at every start of the container.
count=${WORKER_HEALTH_COUNT:-/dev/shm/saha-textile-unanswered}
log=${WORKER_HEALTH_LOG:-/proc/1/fd/1}

answers() { wget -q -T 4 -O /dev/null "http://127.0.0.1:4001/health/$1" 2>/dev/null; }

# Counted before it is asked: where the worker stands still, the check may be cut off by its own time limit.
unanswered=0
if [ -f "$count" ]; then
	unanswered=$(($(cat "$count") + 1))
	echo "$unanswered" >"$count"
fi
if answers live; then
	echo 0 >"$count"
	answers ready
	exit
fi

if [ "$unanswered" -eq "$STOP_AT" ]; then
	printf '{"time":"%s","level":"error","kind":"system","context":"WorkerHealth","msg":"No answer from the worker for %s checks in a row: it is told to stop, and ended if it does not, so that it starts again"}\n' \
		"$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$unanswered" >>"$log"
	pkill -TERM -P 1
elif [ "$unanswered" -ge "$END_AT" ]; then
	pkill -KILL -P 1
fi
exit 1
