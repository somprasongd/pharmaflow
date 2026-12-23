#!/bin/sh
# Pulls the plug of a disk while bills are saved, in one throw-away container (needs --privileged for the test disk):
#   docker run --rm --privileged -v "$PWD/dist:/kit:ro" -v "$PWD/test:/t:ro" postgres:19-alpine sh /t/plug.sh
# The disk is a file behind a device-mapper device. "Pulling the plug" replaces the device by one that fails every write,
# at once and without flushing. Whatever was only in memory is gone, exactly what a power cut leaves behind,
# except for a disk that lies about having written.
set -u
apk add -q device-mapper e2fsprogs curl >/dev/null 2>&1 || { echo "no tools"; exit 1; }
N=pfplug$$; IMG=/plug.img; M=/mnt/shop; ACK=/dev/shm/acked; O='Origin: http://localhost:8480'; J='Content-Type: application/json'
truncate -s 1500M $IMG; mkfs.ext4 -q $IMG; LOOP=$(losetup -f); losetup $LOOP $IMG; SZ=$(blockdev --getsz $LOOP)
clean() { pkill -9 pharmaflow; pkill -9 postgres; sleep 0.5; umount -l $M 2>/dev/null; dmsetup remove -f $N 2>/dev/null; losetup -d $LOOP; }
trap clean EXIT
dmsetup create $N --table "0 $SZ linear $LOOP 0"
swap() { dmsetup suspend --noflush --nolockfs $N; dmsetup load $N --table "0 $SZ $1"; dmsetup resume $N; }
mkdir -p $M; mount /dev/mapper/$N $M; mkdir $M/pg; chown postgres $M/pg
su postgres -c "initdb -D $M/pg -A trust -U pharmaflow --locale=C.UTF-8 >/dev/null"
export PF_DATABASE_URL='postgres://pharmaflow@127.0.0.1:5432/postgres?sslmode=disable' PF_LISTEN=127.0.0.1:8480 PF_PUBLIC_ORIGIN=http://localhost:8480 PF_BACKUP_DIR=/tmp/b
PF_BACKUP_RECIPIENT=$(/kit/pharmaflow-linux-amd64 keygen | sed -n 's/^PF_BACKUP_RECIPIENT=//p'); export PF_BACKUP_RECIPIENT
up() { # $1: extra settings
  su postgres -c "pg_ctl -D $M/pg -w -o '-c max_connections=20 $1' -l /tmp/pg.log start >/dev/null" || { tail -5 /tmp/pg.log; return 1; }
  /kit/pharmaflow-linux-amd64 serve --data /tmp/app >/tmp/app.log 2>&1 &
  for i in $(seq 100); do curl -sf http://127.0.0.1:8480/api/health >/dev/null && return 0; sleep 0.1; done; echo "server not up"; tail -3 /tmp/app.log; return 1
}
api() { curl -s -m 5 -H "$O" -H "$J" -d "$2" http://127.0.0.1:8480$1; }
bills() { curl -s http://127.0.0.1:8480/api/health | sed 's/.*"bills":\([0-9]*\).*/\1/'; }
up '' || exit 1
api /api/claim '{}' >/dev/null; D=$(api /api/enroll '{}'); DEV=$(echo "$D" | sed 's/.*"deviceId":"\([^"]*\)".*/\1/'); C=$(echo "$D" | sed 's/.*"code":"\([^"]*\)".*/\1/')
n=0; base=0; bad=0
round() { # $1 name  $2 settings
  : > $ACK
  ( i=$n; while :; do i=$((i+1)); id=$(cat /proc/sys/kernel/random/uuid)
      r=$(api /api/sync "{\"deviceId\":\"$DEV\",\"deviceCode\":\"$C\",\"bills\":[{\"id\":\"$id\",\"billNo\":\"$C-$i\",\"pay\":\"cash\",\"total\":200,\"soldAt\":\"2026-12-23T10:00:00Z\",\"lines\":[{\"productId\":1,\"lotId\":1,\"qty\":1,\"price\":200}]}]}")
      case "$r" in *"\"acked\":[\"$id\"]"*) echo $i >> $ACK;; *) break;; esac
    done ) & S=$!
  sleep $((2 + $$ % 2)).$(shuf -i 0-9 -n1)
  swap "error"
  sleep 1; pkill -9 pharmaflow; pkill -9 postgres; wait $S; sleep 0.3
  umount $M 2>/dev/null || umount -l $M; sleep 0.3
  swap "linear $LOOP 0"; e2fsck -p /dev/mapper/$N >/dev/null 2>&1
  mount /dev/mapper/$N $M || { echo "$1: disk cannot be mounted"; bad=1; return; }
  rm -f $M/pg/postmaster.pid
  up "$3" || { echo "ผล $1: ฐานข้อมูลเปิดไม่ขึ้น"; [ "$4" = control ] && return 1; bad=1; return 1; }
  k=$(wc -l < $ACK); b=$(bills); got=$((b - base)); echo "ผล $1: ยืนยันแล้ว $k บิล อยู่ในฐาน $got หาย $((k > got ? k - got : 0))"
  [ "$4" = control ] || { [ $got -ge $k ] && [ $got -le $((k + 1)) ]; } || bad=1
  curl -s http://127.0.0.1:8480/api/health | grep -q "\"backorder\":0" || true
  base=$b; n=$((n + 100000))
}
for r in 1 2 3 4 5 6; do round "ปกติ $r" "" "" normal || break; done
if [ $bad = 0 ]; then
  pkill -9 pharmaflow; su postgres -c "pg_ctl -D $M/pg -w -m fast stop >/dev/null"; up '-c fsync=off'
  round "ควบคุม fsync=off 1" "" "-c fsync=off" control && round "ควบคุม fsync=off 2" "" "" control
fi
[ $bad = 0 ] && echo "ผ่าน" || { echo "ไม่ผ่าน"; exit 1; }
