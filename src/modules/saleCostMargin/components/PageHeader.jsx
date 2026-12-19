import React from 'react';
import { Alert, Typography } from 'antd';
import styles from '../pages/SaleCostMarginPages.module.css';

/** Title, one-line description and the page's actions; shows the list error when there is one. */
export function PageHeader({ title, description, actions, error }) {
  return (
    <>
      <div className={styles.header}>
        <div>
          <Typography.Title level={4} className={styles.title}>{title}</Typography.Title>
          <Typography.Text type="secondary">{description}</Typography.Text>
        </div>
        <div className={styles.headerActions}>{actions}</div>
      </div>
      {error && <Alert type="error" showIcon title="Could not load the data" description={error} />}
    </>
  );
}

export default PageHeader;
