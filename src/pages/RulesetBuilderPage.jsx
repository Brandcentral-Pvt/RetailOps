// Backward-compatible entry point only. Editing uses the single Rulesets workspace.
import React from 'react';
import { Navigate, useParams } from 'react-router-dom';
export default function RulesetBuilderPage() {
  const { id } = useParams();
  return <Navigate replace to={id ? '/rule-sets?view=legacy-migration&legacy=' + encodeURIComponent(id) : '/rule-sets?mode=new'}/>;
}
