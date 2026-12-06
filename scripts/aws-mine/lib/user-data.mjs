// The box's user-data: everything it needs to run with no SSH and no Mac.
// Order matters: the hard power-off is scheduled before anything that can
// fail, and the exit trap powers off on every path out. With the instance
// launched with --instance-initiated-shutdown-behavior terminate, power-off
// is termination, so a box never idles and never outlives MAX_MINUTES.

const SAFE = /^[A-Za-z0-9._:/+-]+$/;

export function renderUserData({ bucket, region, runId, bundleSha256, maxMinutes, instanceType }) {
  const values = { bucket, region, runId, bundleSha256, instanceType };
  for (const [name, value] of Object.entries(values))
    if (!value || !SAFE.test(String(value))) throw new Error(`user-data: unsafe or empty ${name}`);
  if (!Number.isInteger(maxMinutes) || maxMinutes < 10 || maxMinutes > 24 * 60)
    throw new Error('user-data: maxMinutes must be an integer from 10 to 1440');
  return `#!/bin/bash
# mistboard corpus-mine box, run ${runId}
set -uo pipefail
# Hard cap first: whatever happens below, the box powers off (terminates) by then.
shutdown -h +${maxMinutes}
LOG=/var/log/mistboard-mine.log
exec >>"$LOG" 2>&1
export BUCKET=${bucket} REGION=${region} RUN_ID=${runId} BUNDLE_SHA256=${bundleSha256} INSTANCE_TYPE=${instanceType}
export AWS_DEFAULT_REGION=$REGION
IID=unknown
finish() {
  code=$?
  if [ "$code" -ne 0 ] && command -v aws >/dev/null; then
    phase=setup-failed; [ "$code" -eq 3 ] && phase=bench-mismatch
    printf '{"owner":"%s","phase":"%s","exitCode":%s,"lastSeen":"%s"}' "$IID" "$phase" "$code" "$(date -u +%FT%TZ)" \\
      | aws s3 cp - "s3://$BUCKET/runs/$RUN_ID/boxes/$IID.json" || true
  fi
  command -v aws >/dev/null && aws s3 cp "$LOG" "s3://$BUCKET/runs/$RUN_ID/logs/$IID.log" || true
  shutdown -h now
}
trap finish EXIT
set -e
TOKEN=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 21600')
md() { curl -fsS -H "X-aws-ec2-metadata-token: $TOKEN" "http://169.254.169.254/latest/meta-data/$1"; }
export IID=$(md instance-id) AZ=$(md placement/availability-zone)
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl unzip ca-certificates >/dev/null
curl -fsSL --retry 3 https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip -o /tmp/awscliv2.zip
unzip -q /tmp/awscliv2.zip -d /tmp && /tmp/aws/install >/dev/null
aws s3 cp --only-show-errors "s3://$BUCKET/runs/$RUN_ID/input/bundle.tgz" /opt/bundle.tgz
echo "$BUNDLE_SHA256  /opt/bundle.tgz" | sha256sum -c -
mkdir -p /opt/work && tar -xzf /opt/bundle.tgz -C /opt/work
bash /opt/work/aws-mine/box/start.sh
`;
}
