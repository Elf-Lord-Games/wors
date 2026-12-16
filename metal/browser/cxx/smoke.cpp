#include <cstdio>
#include <string>
#include <thread>
#include <vector>

int main() {
    const std::vector<int> numbers = {2, 3, 5, 7};
    std::string result;
    std::thread worker([&] {
        int sum = 0;
        for (int number : numbers)
            sum += number;
        result = "standalone " + std::to_string(sum);
    });
    worker.join();
    if (result != "standalone 17")
        return 1;
    volatile __int128 dividend = (static_cast<__int128>(1) << 100) + 17;
    volatile __int128 divisor = (static_cast<__int128>(1) << 50);
    if (dividend / divisor != divisor || dividend % divisor != 17)
        return 2;
    std::puts("WORS_CXX_SMOKE_PASSED");
    return 0;
}
