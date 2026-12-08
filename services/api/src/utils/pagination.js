function parsePagination(query = {}, { defaultLimit = 20, maxLimit = 100 } = {}) {
    const rawPage = Number.parseInt(query.page, 10);
    const rawLimit = Number.parseInt(query.limit, 10);

    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(rawLimit, maxLimit)
        : defaultLimit;
    const offset = (page - 1) * limit;

    return { page, limit, offset };
}

module.exports = {
    parsePagination
};
