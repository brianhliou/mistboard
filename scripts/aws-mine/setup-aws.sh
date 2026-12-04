#!/usr/bin/env bash
# One-time AWS setup for scripts/aws-mine, run by an account admin in
# CloudShell (the `compute` profile cannot write IAM or S3). Idempotent: it
# reads before it creates, and a second run changes nothing but the two
# inline policies, which it rewrites to the same text.
#
#   BUCKET=<globally unique name> REGION=<region> bash setup-aws.sh
#   optional: EXPIRE_DAYS=90 (lifecycle rule that deletes runs/ objects after N days)
#             COMPUTE_USER=mistboard-compute
#
# Creates:
#   s3://$BUCKET                 public access blocked, SSE-S3 default
#   role mistboard-mining-box    EC2 trust; inline policy: its own bucket only
#   instance profile mistboard-mining-box, holding the role
#   inline policy on $COMPUTE_USER: PassRole on that role, S3 on that bucket
set -euo pipefail
: "${BUCKET:?set BUCKET}"
: "${REGION:?set REGION}"
COMPUTE_USER=${COMPUTE_USER:-mistboard-compute}
ROLE=mistboard-mining-box
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
say() { printf '%s\n' "$*"; }

# Bucket.
if aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  say "bucket $BUCKET: exists"
else
  if [ "$REGION" = us-east-1 ]; then
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" >/dev/null
  else
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" \
      --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
  fi
  say "bucket $BUCKET: created in $REGION"
fi
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
say "bucket $BUCKET: public access blocked, SSE-S3 on"
if [ -n "${EXPIRE_DAYS:-}" ]; then
  aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration \
    "{\"Rules\":[{\"ID\":\"expire-runs\",\"Status\":\"Enabled\",\"Filter\":{\"Prefix\":\"runs/\"},\"Expiration\":{\"Days\":$EXPIRE_DAYS},\"AbortIncompleteMultipartUpload\":{\"DaysAfterInitiation\":2}}]}"
  say "bucket $BUCKET: runs/ objects expire after $EXPIRE_DAYS days"
fi

BUCKET_ARN="arn:aws:s3:::$BUCKET"
S3_POLICY=$(cat <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:ListBucket"],"Resource":"$BUCKET_ARN"},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":"$BUCKET_ARN/*"}
]}
EOF
)

# Role the boxes run as.
if aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  say "role $ROLE: exists"
else
  aws iam create-role --role-name "$ROLE" --description "mistboard corpus-mine spot boxes" \
    --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  say "role $ROLE: created"
fi
aws iam put-role-policy --role-name "$ROLE" --policy-name mining-bucket --policy-document "$S3_POLICY"
say "role $ROLE: inline policy mining-bucket (s3 on $BUCKET only)"

if aws iam get-instance-profile --instance-profile-name "$ROLE" >/dev/null 2>&1; then
  say "instance profile $ROLE: exists"
else
  aws iam create-instance-profile --instance-profile-name "$ROLE" >/dev/null
  say "instance profile $ROLE: created"
fi
if aws iam get-instance-profile --instance-profile-name "$ROLE" \
  --query "InstanceProfile.Roles[?RoleName=='$ROLE'] | length(@)" --output text | grep -qx 1; then
  say "instance profile $ROLE: holds role $ROLE"
else
  aws iam add-role-to-instance-profile --instance-profile-name "$ROLE" --role-name "$ROLE"
  say "instance profile $ROLE: role $ROLE added"
fi

# What the launcher's user may do beyond EC2FullAccess.
aws iam put-user-policy --user-name "$COMPUTE_USER" --policy-name mistboard-mining-launch --policy-document "$(cat <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"iam:PassRole","Resource":"arn:aws:iam::$ACCOUNT:role/$ROLE",
  "Condition":{"StringEquals":{"iam:PassedToService":"ec2.amazonaws.com"}}},
 {"Effect":"Allow","Action":["s3:ListBucket"],"Resource":"$BUCKET_ARN"},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":"$BUCKET_ARN/*"}
]}
EOF
)"
say "user $COMPUTE_USER: inline policy mistboard-mining-launch (PassRole on $ROLE, s3 on $BUCKET)"

say ""
say "Done. On the Mac, write the non-secret config:"
say "  mkdir -p ~/.config/mistboard && printf 'BUCKET=%s\\nREGION=%s\\n' $BUCKET $REGION > ~/.config/mistboard/aws-mining.env"
