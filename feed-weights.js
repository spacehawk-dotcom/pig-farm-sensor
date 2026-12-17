(function (root) {
    'use strict';

    const specialPlusKg = 10;
    const bagKg = bin => ({
        '지대 1': 10,
        '지대 후보돈': 25,
        '지대 우유 사료': 10,
        '지대 스페셜플러스': specialPlusKg
    }[bin] || 20);

    // 포장 중량이 없던 스페셜플러스 주문은 20kg으로 톤수를 저장했다.
    // 원래 포 수를 복원한 뒤 조회용 사본에만 새 중량을 적용한다.
    function normalizeOrder(order) {
        if (order?.bulkBin !== '지대 스페셜플러스' || Number(order.bagWeightKg) === specialPlusKg) return order;
        const originalKg = Number(order.bagWeightKg ?? 20);
        const bags = Number(order.quantity) * 1000 / originalKg;
        if (!(originalKg > 0) || !Number.isFinite(bags) || bags <= 0 || Math.abs(bags - Math.round(bags)) > 1e-6) return order;
        return { ...order, quantity: Math.round(bags) * specialPlusKg / 1000, bagWeightKg: specialPlusKg };
    }

    const api = { specialPlusKg, bagKg, normalizeOrder };
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.FeedWeights = api;
})(globalThis);
