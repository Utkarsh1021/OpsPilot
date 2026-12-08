function isGlobalOperator(user) {
    return Boolean(user && (user.role === 'admin' || user.role === 'devops'));
}

function canAccessProject(user, project) {
    if (!user || !project) return false;
    if (isGlobalOperator(user)) return true;
    const ownerId = project.created_by ?? project.project_created_by ?? null;
    return Boolean(ownerId && ownerId === user.id);
}

function canMutateProject(user, project) {
    if (!user || user.role === 'viewer') return false;
    return canAccessProject(user, project);
}

module.exports = {
    isGlobalOperator,
    canAccessProject,
    canMutateProject
};
