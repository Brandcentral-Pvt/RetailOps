import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Select, Space, Switch } from 'antd';
import { Store } from 'lucide-react';
import { sellerApi } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import styles from './SellerWorkspaceModals.module.css';

const MARKET_OPTIONS = [
  { value: 'amazon.in', label: 'Amazon.in', permission: 'marketplace_amazon' },
  { value: 'ajio', label: 'Ajio', permission: 'marketplace_ajio' },
  { value: 'myntra', label: 'Myntra', permission: 'marketplace_myntra' },
];
const managerId = manager => typeof manager === 'string' ? manager : manager?._id || manager?.id;
const managerName = manager => [manager.firstName, manager.lastName].filter(Boolean).join(' ') || 'Assigned manager';
const routeKey = pair => JSON.stringify([pair.assigneeId,pair.reviewerId]);
const normaliseMarket = value => ['amazon', 'amazon india', 'amazon_in', 'amazon-in'].includes(String(value).trim().toLowerCase()) ? 'amazon.in' : String(value || '').trim().toLowerCase();

function SellerForm({ onClose, onSave, isGlobalUser, initialData }) {
  const { user } = useAuth();
  const [form] = Form.useForm();
  const [confirm, contextHolder] = Modal.useModal();
  const [options, setOptions] = useState({ loading: true, error: null, managers: [] });
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  const [routingAttempt,setRoutingAttempt] = useState(0);
  const [taskRoutes,setTaskRoutes] = useState({loading:true,error:null,options:[],current:null});
  const [selectedRoute,setSelectedRoute] = useState(null);
  const [routeDirty,setRouteDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(null);
  const saving = useRef(false);
  const mounted = useRef(true);
  const isEdit = Boolean(initialData);
  const grants = user?.permissions || [];
  const hasMarketGrant = MARKET_OPTIONS.some(item => grants.includes(item.permission));
  const canSetTaskOwner = isEdit && isGlobalUser && (grants.includes('tasks_manage') || grants.includes('*'));
  const marketplaceOptions = MARKET_OPTIONS.filter(item => !hasMarketGrant || grants.includes('*') || grants.includes(item.permission));
  const initialManagers = initialData?.managers || initialData?.assignedUserIds || [];
  const initialValues = {
    name: initialData?.name || '',
    email: initialData?.email || '',
    marketplace: normaliseMarket(initialData?.marketplace) || marketplaceOptions[0]?.value,
    sellerId: initialData?.sellerId || '',
    poCode: initialData?.poCode || '',
    dfCode: initialData?.dfCode || '',
    warehouseCode: initialData?.warehouseCode || '',
    isActive: initialData ? initialData.status === 'Active' : true,
    assignedUserIds: initialManagers.map(managerId).filter(Boolean),
  };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    sellerApi.getOptions({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      if (!result?.success || !Array.isArray(result.data)) throw new Error('Manager options could not be loaded.');
      setOptions({ loading: false, error: null, managers: result.data });
    }).catch(error => {
      if (!controller.signal.aborted) setOptions({ loading: false, error: error.message || 'Manager options could not be loaded.', managers: [] });
    });
    return () => controller.abort();
  }, [optionsAttempt]);

  useEffect(() => {
    if (!canSetTaskOwner) return;
    const controller = new AbortController();
    sellerApi.getTaskOwnerOptions(initialData._id, {signal:controller.signal}).then(result=>{
      if(controller.signal.aborted)return;
      if(!result?.success || !Array.isArray(result.data?.options))throw new Error('Task owner choices are unavailable.');
      setTaskRoutes({loading:false,error:null,options:result.data.options,current:result.data.current||null});
      setSelectedRoute(result.data.current ? routeKey(result.data.current) : null);
      setRouteDirty(false);
    }).catch(error=>{
      if(!controller.signal.aborted)setTaskRoutes({loading:false,error:error.message||'Could not load task owner choices.',options:[],current:null});
    });
    return ()=>controller.abort();
  },[canSetTaskOwner,initialData?._id,routingAttempt]);

  const taskRouteOptions = taskRoutes.options;
  const currentTaskRoute = taskRoutes.current;
  const taskRouteChoices = useMemo(()=>{
    const mapped = taskRouteOptions.map(pair=>({
      value:routeKey(pair),
      label:`${pair.assigneeName?.trim()||pair.assigneeId} · Supervisor: ${pair.reviewerName?.trim()||pair.reviewerId}`,
    }));
    if(currentTaskRoute&&!mapped.some(item=>item.value===routeKey(currentTaskRoute)))
      mapped.unshift({value:routeKey(currentTaskRoute),label:'Previous owner or supervisor mapping is no longer valid',disabled:true});
    return mapped;
  },[taskRouteOptions,currentTaskRoute]);
  const managerOptions = useMemo(() => {
    const choices = new Map(options.managers.map(manager => [managerId(manager), { value: managerId(manager), label: managerName(manager) }]));
    for (const manager of initialData?.managers || []) {
      const id = managerId(manager);
      if (id && !choices.has(id)) choices.set(id, { value: id, label: typeof manager === 'object' ? managerName(manager) : 'Assigned manager', disabled: true });
    }
    return [...choices.values()].filter(option => option.value);
  }, [options.managers, initialData]);

  function requestClose() {
    if (saving.current) return;
    if (!form.isFieldsTouched() && !routeDirty) return onClose();
    confirm.confirm({
      zIndex: 1080, rootClassName: styles.catalogSubdialog,
      title: 'Discard unsaved changes?',
      content: 'Your changes to this seller have not been saved.',
      okText: 'Discard changes', cancelText: 'Keep editing',
      okButtonProps: { danger: true }, onOk: onClose,
    });
  }

  async function submit() {
    if (saving.current) return;
    saving.current = true;
    setSubmitError(null);
    try {
      const values = await form.validateFields();
      const assignmentsChanged = form.isFieldTouched('assignedUserIds');
      if (assignmentsChanged && (options.loading || options.error)) throw new Error('Reload account managers before saving assignment changes.');
      // Build a small explicit payload. Integration credentials and read-only
      // profile fields can never be copied from the response into this request.
      const payload = {
        name: values.name.trim(),
        email: values.email?.trim() || '',
        status: values.isActive ? 'Active' : 'Paused',
        poCode: values.poCode?.trim() || '',
        dfCode: values.dfCode?.trim() || '',
        warehouseCode: values.warehouseCode?.trim() || '',
      };
      if (!isEdit) {
        payload.marketplace = values.marketplace;
        payload.sellerId = values.sellerId.trim();
      }
      if (isGlobalUser && (!isEdit || assignmentsChanged) && !options.loading && !options.error) payload.assignedUserIds = values.assignedUserIds || [];
      if (routeDirty) {
        if (taskRoutes.loading || taskRoutes.error) throw new Error('Reload task owner options before saving the task assignment.');
        const pair=taskRoutes.options.find(item=>routeKey(item)===selectedRoute);
        if(selectedRoute&&!pair)throw new Error('Select a currently assigned employee and supervisor.');
        payload.taskRouting=pair?{assigneeId:pair.assigneeId,reviewerId:pair.reviewerId}:null;
      }
      setSubmitting(true);
      await onSave(payload);
    } catch (error) {
      if (!mounted.current) return;
      if (error?.errorFields?.length) form.scrollToField(error.errorFields[0].name, { focus: true });
      else setSubmitError(error?.message || 'Seller could not be saved. Your changes are still here.');
    } finally {
      saving.current = false;
      if (mounted.current) setSubmitting(false);
    }
  }

  return (
    <Modal open centered width={640} destroyOnHidden className={styles.formModal}
      title={<div className={styles.dialogTitle}><Store size={19} /><span>{isEdit ? `Edit seller: ${initialData.name}` : 'Create seller'}</span></div>}
      onCancel={requestClose} keyboard={!submitting} mask={{ closable: !submitting }}
      closable={{ disabled: submitting }}
      footer={<div className={styles.formFooter}>
        <span className={styles.muted}>{submitting ? 'Saving seller changes...' : 'Required fields are marked with *.'}</span>
        <Space><Button onClick={requestClose} disabled={submitting}>Cancel</Button><Button type="primary" aria-label={isEdit ? 'Save changes' : 'Create seller'} aria-busy={submitting} disabled={submitting} onClick={submit} loading={submitting}>{isEdit ? 'Save changes' : 'Create seller'}</Button></Space>
      </div>}
    >
      {contextHolder}
      <div data-testid="seller-form" className={styles.formBody}>
        <p className={styles.intro}>{isEdit ? 'Update the seller profile and account ownership.' : 'Add a storefront and assign the people responsible for it.'}</p>
        {submitError && <Alert role="alert" type="error" showIcon title="Seller could not be saved" description={submitError} />}
        <Form form={form} layout="vertical" initialValues={initialValues} disabled={submitting} onFinish={submit} scrollToFirstError>
          <section className={styles.formSection} aria-labelledby="seller-identity-heading">
            <h3 id="seller-identity-heading">Storefront identity</h3>
            <Form.Item name="name" label="Seller name" rules={[{ required: true, whitespace: true, message: 'Enter a seller name.' }, { min: 2, max: 255, transform: value => value?.trim(), message: 'Use between 2 and 255 characters.' }]}>
              <Input autoFocus maxLength={255} placeholder="Enter the storefront or brand name" autoComplete="organization" />
            </Form.Item>
            <div className={styles.fieldGrid}>
              <Form.Item name="marketplace" label="Marketplace" rules={[{ required: true, message: 'Select a marketplace.' }]}>
                <Select aria-label="Marketplace" disabled={isEdit || submitting} options={marketplaceOptions} />
              </Form.Item>
              <Form.Item name="sellerId" label="Seller ID" rules={[{ required: !isEdit, whitespace: true, message: 'Enter the external seller ID.' }, { max: 100, message: 'Use at most 100 characters.' }]}>
                <Input maxLength={100} disabled={isEdit} placeholder="External seller ID" autoComplete="off" />
              </Form.Item>
            </div>
            {isEdit && <p className={styles.fieldHint}>Marketplace and seller ID identify this storefront and cannot be changed here.</p>}
          </section>
          <section className={styles.formSection} aria-labelledby="seller-codes-heading">
            <h3 id="seller-codes-heading">Vendor / warehouse codes</h3>
            <p className={styles.fieldHint}>Optional codes used by the Sale Cost Margin module to identify this seller's PO/DF and warehouse rows.</p>
            <div className={styles.fieldGrid}>
              <Form.Item name="poCode" label="PO code">
                <Input maxLength={100} placeholder="e.g. S61YH" autoComplete="off" />
              </Form.Item>
              <Form.Item name="dfCode" label="DF code">
                <Input maxLength={100} placeholder="e.g. 6S822" autoComplete="off" />
              </Form.Item>
            </div>
            <Form.Item name="warehouseCode" label="Warehouse code(s)">
              <Input maxLength={255} placeholder="e.g. GGN1, DEL2" autoComplete="off" />
            </Form.Item>
          </section>
          <section className={styles.formSection} aria-labelledby="seller-ownership-heading">
            <h3 id="seller-ownership-heading">Contact and ownership</h3>
            <Form.Item name="email" label="Contact email" rules={[{ max: 255, message: 'Use at most 255 characters.' }, { validator: (_, value) => !value?.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? Promise.resolve() : Promise.reject(new Error('Enter a valid email address.')) }]}>
              <Input maxLength={255} placeholder="seller@example.com" autoComplete="email" />
            </Form.Item>
            {isGlobalUser && <>
              {options.error && <Alert role="alert" type="warning" showIcon title="Account managers are unavailable" description="Existing assignments will be kept. You can save other profile changes or retry to edit assignments." action={<Button size="small" onClick={() => { setOptions({ loading: true, error: null, managers: [] }); setOptionsAttempt(value => value + 1); }}>Retry managers</Button>} />}
              <Form.Item name="assignedUserIds" label="Account managers" extra="Choose the managers responsible for this storefront.">
                <Select aria-label="Account managers" mode="multiple" options={managerOptions} optionFilterProp="label" showSearch maxTagCount="responsive" loading={options.loading} disabled={submitting || options.loading || Boolean(options.error)} placeholder={options.loading ? 'Loading account managers...' : 'No managers assigned'} />
              </Form.Item>
              {canSetTaskOwner && <>
                {taskRoutes.error && <Alert role="alert" type="warning" showIcon title="Task owner options unavailable"
                  description="Other seller changes can be saved. Retry before changing task ownership."
                  action={<Button size="small" onClick={()=>{setTaskRoutes(old=>({...old,loading:true,error:null}));setRoutingAttempt(value=>value+1);}}>Retry</Button>}/>}
                <Form.Item label="Primary task owner and reviewer"
                  extra="Choose one employee responsible for all brands under this seller and their direct supervisor. This does not remove anyone else's seller access. Rule preview checks their current permissions and availability.">
                  <Select aria-label="Primary task owner and reviewer" showSearch allowClear optionFilterProp="label"
                    value={selectedRoute} onChange={value=>{setSelectedRoute(value??null);setRouteDirty(true);}}
                    loading={taskRoutes.loading} disabled={taskRoutes.loading||Boolean(taskRoutes.error)}
                    options={taskRouteChoices} placeholder={taskRoutes.loading?'Loading task ownership...':'Select one employee and supervisor'}/>
                </Form.Item>
                {!taskRoutes.loading&&!taskRoutes.error&&taskRoutes.options.length===0 &&
                  <p className={styles.fieldHint}>No direct employee and supervisor combination exists. Check seller access and supervisor mapping in User Management.</p>}
              </>}
            </>}
          </section>
          <section className={styles.statusSection}>
            <div><h3>Seller status</h3><p>Paused sellers retain their catalog and history. Synchronization stays paused until they are resumed.</p></div>
            <Form.Item name="isActive" valuePropName="checked" noStyle><Switch aria-label="Seller status" checkedChildren="Active" unCheckedChildren="Paused" /></Form.Item>
          </section>
        </Form>
      </div>
    </Modal>
  );
}

export default function AddSellerModal(props) {
  return <SellerForm key={props.initialData?._id || 'new-seller'} {...props} />;
}
