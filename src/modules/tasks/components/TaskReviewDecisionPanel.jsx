import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Form, Input, Radio, Space, Typography } from 'antd';
import { CheckOutlined, RollbackOutlined } from '@ant-design/icons';

const { Text } = Typography;
const labels = { APPROVE: 'Approve work', REWORK: 'Return for rework', REJECT: 'Reject submission' };

export default function TaskReviewDecisionPanel({ detail, busy, stale, onDecision, onDirtyChange }) {
  const [decision, setDecision] = useState('APPROVE');
  const [feedback, setFeedback] = useState('');
  const [validation, setValidation] = useState('');
  const dirtyChanged = useRef(onDirtyChange);
  useLayoutEffect(()=>{dirtyChanged.current=onDirtyChange;},[onDirtyChange]);
  const review = detail.review;
  const editable = review?.canDecide === true;
  const blocked = busy || stale || !editable;
  const needsFeedback = decision !== 'APPROVE';

  useEffect(() => {
    dirtyChanged.current?.(Boolean(feedback.trim() || decision !== 'APPROVE'));
  }, [feedback, decision]);
  useEffect(() => () => dirtyChanged.current?.(false), []);

  async function submit() {
    if (blocked) return;
    if (needsFeedback && !feedback.trim()) {
      setValidation('Explain what needs to change before returning or rejecting this submission.');
      return;
    }
    setValidation('');
    const saved = await onDecision(decision, { ...(feedback.trim() ? { feedback: feedback.trim() } : {}) });
    if (saved) { setFeedback(''); setDecision('APPROVE'); }
  }

  if (!editable) return null;
  return <Card className="tasks-review-command" title="Your decision"
    extra={detail.task.status === 'SUBMITTED' && <Button disabled={blocked} onClick={() => onDecision('BEGIN_REVIEW')}>Begin review</Button>}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Text type="secondary">Review submission revision {detail.submission.revision}. Approval accepts the employee's work.{detail.plan?.viewKey === 'BUY_BOX_V1' && ' It does not verify Buy Box recovery.'}</Text>
      {review.blockingItemCount > 0 && <Alert showIcon type="info" message={`${review.blockingItemCount} item${review.blockingItemCount === 1 ? '' : 's'} need explicit acceptance before approval`}
        description="Review the submitted ASIN records below. You can return the task for rework at any time with clear feedback." />}
      <Form layout="vertical" onFinish={submit} style={{ width: '100%' }}>
        <Form.Item label="Review decision">
          <Radio.Group aria-label="Review decision" value={decision} disabled={blocked} onChange={event => { setDecision(event.target.value); setValidation(''); }}>
            <Space direction="vertical">
              {Object.entries(labels).map(([value, label]) => <Radio value={value} key={value}>{label}</Radio>)}
            </Space>
          </Radio.Group>
        </Form.Item>
        <Form.Item label={needsFeedback ? 'Feedback for the employee' : 'Review note (optional)'} required={needsFeedback}
          validateStatus={validation ? 'error' : undefined} help={validation || (needsFeedback ? 'The employee will see this feedback in My Day.' : undefined)}>
          <Input.TextArea aria-label="Review feedback" value={feedback} disabled={blocked} maxLength={2000} showCount autoSize={{ minRows: 3, maxRows: 8 }}
            placeholder={needsFeedback ? 'Describe the correction and the evidence you need.' : 'Add context to your decision.'}
            onChange={event => { setFeedback(event.target.value); setValidation(''); }} />
        </Form.Item>
        <div className="tasks-review-command__actions">
          <Button type="primary" htmlType="submit" danger={decision === 'REJECT'} icon={decision === 'APPROVE' ? <CheckOutlined /> : <RollbackOutlined />}
            loading={busy} disabled={blocked || (decision === 'APPROVE' && !review.canApprove)}>{labels[decision]}</Button>
          {decision === 'REJECT' && <Text type="secondary">The employee can correct the work and submit a new revision.</Text>}
        </div>
      </Form>
    </Space>
  </Card>;
}
