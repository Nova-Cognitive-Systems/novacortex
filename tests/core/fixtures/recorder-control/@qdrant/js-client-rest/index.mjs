// Stand-in for the control of the import recorder (K.3, C-03). The Qdrant
// client is no longer a dependency (K.15, C-07). The control still has to
// show that the recorder reports an import whose specifier names that client,
// otherwise "no Qdrant import recorded" would prove nothing. This module has
// the specifier and no behaviour.
export const loaded = true;
