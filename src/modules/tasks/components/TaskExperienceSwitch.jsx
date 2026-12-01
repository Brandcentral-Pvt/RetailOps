import React from 'react';
import { Button, Space } from 'antd';

export default function TaskExperienceSwitch({ value, onChange, existingLabel = 'Existing tasks', disabled = false }) {
  return <Space wrap role="group" aria-label="Task workflow selection">
    <Button type={value === 'versioned' ? 'primary' : 'default'} aria-pressed={value === 'versioned'} disabled={disabled} onClick={() => onChange('versioned')}>
      Template workflows
    </Button>
    <Button type={value === 'existing' ? 'primary' : 'default'} aria-pressed={value === 'existing'} disabled={disabled} onClick={() => onChange('existing')}>
      {existingLabel}
    </Button>
  </Space>;
}
